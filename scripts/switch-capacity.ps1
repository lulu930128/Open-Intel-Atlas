# Run in the OLA checkout against a prepared, locally verified receipt directory.
param([Parameter(Mandatory)][string]$ReceiptDir,
      [Parameter(Mandatory)][int]$ExpectedPid,
      [Parameter(Mandatory)][int]$ExpectedTray,
      [Parameter(Mandatory)][string]$SeedDirectory, [string]$Priority="", [switch]$ResumeLeases, [switch]$RuntimeOnly)
$ErrorActionPreference="Stop"
$v=(Resolve-Path -LiteralPath $ReceiptDir).Path
$prev=Get-Content "$v/manifest.json" -Raw | ConvertFrom-Json
$uri='http://127.0.0.1:8790/api/v1/runtime'
$cur=Invoke-RestMethod $uri -TimeoutSec 5
if($cur.pid -ne $ExpectedPid -or $cur.source_fingerprint.digest -ne $prev.old){throw 'owner drift'}
$cur |ConvertTo-Json -Depth 8|Set-Content "$v/pre.json" -Encoding UTF8
$chain=@()
$id=$cur.pid
foreach($marker in 'atlasServer\.js','run-atlas\.ps1','atlas-tray\.ps1'){
 $p=Get-CimInstance Win32_Process -Filter "ProcessId=$id"
 if(!$p -or $p.CommandLine -notmatch $marker){throw 'unexpected owner'}
 $chain+=($p|Select-Object Name,ProcessId,ParentProcessId,CreationDate)
 $id=$p.ParentProcessId
}
if($chain[2].ProcessId -ne $ExpectedTray){throw "tray drift"}
$chain|ConvertTo-Json|Set-Content "$v/owner.json"
if(Test-Path "$v/post.json"){throw "Receipt already used"}
if((Get-NetTCPConnection -LocalPort 8790 -State Listen).OwningProcess -ne $cur.pid){throw "port owner"}
$disk=node --input-type=module -e "import {sourceFingerprint} from './src/atlasSourceFingerprint.js';console.log(sourceFingerprint('.').digest)"
if($disk -ne $prev.new){throw 'candidate drift'}
$deadline=if($ResumeLeases){(Get-Date).AddSeconds(5)}else{(Get-Date).AddSeconds(300)}
do {
 $idle=python -B -c "import sqlite3; c=sqlite3.connect('file:data/db/atlas.sqlite?mode=ro',uri=True);print(c.execute('select count(*) from source_runs where status=?',('running',)).fetchone()[0])"
 if($idle -eq '0'){
   $reads=(Invoke-RestMethod 'http://127.0.0.1:8790/api/v1/health' -TimeoutSec 5).search_readers
   if($reads.active -eq 0 -and $reads.waiting -eq 0){break}
   $idle='reads'
 }
 Start-Sleep -Milliseconds 500
}while((Get-Date) -lt $deadline)
if($idle -ne '0' -and !$ResumeLeases){throw 'collection busy'}
if((Invoke-RestMethod $uri -TimeoutSec 3).instance_id -ne $cur.instance_id){throw "owner changed"}
$gate=Join-Path $PWD.Path "data/db/.atlas-maintenance"
$main=Join-Path $PWD.Path "data/db/atlas.sqlite"
$prior=Join-Path $v "original-cutover.db"
if((Test-Path $gate) -or (Test-Path $prior) -or (Test-Path "$v/pre-cap") -or !$env:PROJECT_TEST_TEMP){throw "use a fresh checkpoint and protected temp directory"}
$ident=python -B scripts/stage-capacity.py identify | ConvertFrom-Json
if($LASTEXITCODE -or !$ident.original){throw "unknown main"}
$state=@{owner=$PID;resume=[bool]$ResumeLeases;created=(Get-Process -Id $PID).StartTime.ToUniversalTime().Ticks.ToString()
    phase="staging";receipts=$v;original=$ident.original;archive=$ident.archive}
function Confirm-AtlasStopped {
    if((Get-Process -Id $ExpectedPid -ErrorAction SilentlyContinue) -or
        (Get-NetTCPConnection -LocalPort 8790 -State Listen -ErrorAction SilentlyContinue) -or
        !(Get-Process -Id $ExpectedTray -ErrorAction SilentlyContinue)){throw "owner drift"}
    if((Get-Content -LiteralPath $gate -Raw | ConvertFrom-Json).owner -ne $PID){throw "gate drift"}
}
$encode=[Text.UTF8Encoding]::new($false)
[IO.File]::WriteAllText("$gate.new",($state|ConvertTo-Json),$encode)
[IO.File]::Move("$gate.new",$gate)
$t=Get-Date
try {
    $reads=(Invoke-RestMethod 'http://127.0.0.1:8790/api/v1/health' -TimeoutSec 5).search_readers
    if($reads.active -or $reads.waiting -or (Invoke-RestMethod $uri -TimeoutSec 3).instance_id -ne $cur.instance_id){throw "active readers or owner drift"}
    $busy=python -B -c "import sqlite3; c=sqlite3.connect('file:data/db/atlas.sqlite?mode=ro',uri=True);print(c.execute('select count(*) from source_runs where status=?',('running',)).fetchone()[0])"
    if($busy -ne '0'){
        if(!$ResumeLeases){throw 'collection resumed'}
        $confirmed=python -B scripts/stage-capacity.py leases
        if($LASTEXITCODE -or $confirmed -ne $busy){throw 'unrecoverable lease'}
    }
    if($RuntimeOnly){
        python -B -c "import sqlite3,json; c=sqlite3.connect('file:data/db/atlas.sqlite?mode=ro',uri=True);c.row_factory=sqlite3.Row;print(json.dumps([dict(r) for r in c.execute('select id run_id,source_id,started_at from source_runs where status=?',('running',))]))" |Set-Content "$v/leases.json" -Encoding ascii
        if($LASTEXITCODE){throw 'cannot verify leases'}
    }
    @{at=$t.ToString("o");running=$busy;pid=$cur.pid;temp=$env:PROJECT_TEST_TEMP}|ConvertTo-Json | Set-Content "$v/switch.json"
    Stop-Process -Id $cur.pid -ErrorAction Stop
    Wait-Process -Id $cur.pid -Timeout 12 -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
    Confirm-AtlasStopped
    if(!$RuntimeOnly){
    python -B -u scripts/stage-capacity.py stage $v $SeedDirectory $Priority
    if($LASTEXITCODE){throw 'offline verification failed'}
    Confirm-AtlasStopped
    $ready=Get-Content "$v/staged.json" -Raw|ConvertFrom-Json
    $stage=Join-Path $env:PROJECT_TEST_TEMP "trial.db"
    if($ready.trial -ne $stage -or !$ready.sha256){throw 'unverified stage'}
    $disk=node --input-type=module -e "import {sourceFingerprint} from './src/atlasSourceFingerprint.js';console.log(sourceFingerprint('.').digest)"
    if($disk -ne $prev.new){throw 'candidate drift'}
    $state.phase='replacing'
    [IO.File]::WriteAllText("$gate.new",($state|ConvertTo-Json),$encode)
    [IO.File]::Replace("$gate.new",$gate,"$v/staging-gate.json")
    [IO.File]::Replace($stage,$main,$prior)
    if((Get-FileHash -LiteralPath $main).Hash -ne $ready.sha256){throw 'installed digest mismatch'}
    } else {
        if((Get-Item -LiteralPath $main).Length -lt 1){throw 'missing database'}
        $installed=python -B scripts/stage-capacity.py identify | ConvertFrom-Json
        if($installed.original -ne $state.original -or $installed.archive -ne $state.archive){throw "unexpected database"}
    }
    Confirm-AtlasStopped
    Remove-Item -LiteralPath $gate
} catch {
    if($state.phase -eq 'staging'){
        if(Get-Process -Id $ExpectedPid -ErrorAction SilentlyContinue){Remove-Item -LiteralPath $gate}
        else {python -B scripts/stage-capacity.py recover}
    }
    throw
}
for($i=0;$i -lt 180;$i++){
    Start-Sleep -Milliseconds 750
    try{$post=Invoke-RestMethod $uri -TimeoutSec 2}catch{continue}
    if($post.pid -eq $cur.pid){continue}
    if($post.source_fingerprint.digest -ne $prev.new -or $post.installation_id -ne $cur.installation_id){throw "runtime mismatch"}
    $post |ConvertTo-Json -Depth 8|Set-Content "$v/post.json" -Encoding UTF8
    ((Get-Date)-$t).TotalSeconds|Set-Content "$v/restartSeconds.txt"
    $post |Select-Object pid,started_at,source_fingerprint |ConvertTo-Json
    exit 0
}
throw "Tray recovery not confirmed"
