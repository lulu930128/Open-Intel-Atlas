# Run in the OLA checkout against a prepared, locally verified receipt directory.
param([Parameter(Mandatory)][string]$ReceiptDir,
      [Parameter(Mandatory)][int]$ExpectedPid,
      [Parameter(Mandatory)][int]$ExpectedTray)
$ErrorActionPreference="Stop"
$v=(Resolve-Path -LiteralPath $ReceiptDir).Path
$prev=Get-Content "$v/manifest.json" -Raw | ConvertFrom-Json
$backup=Get-Content "$v/pre112/verified.json" -Raw |ConvertFrom-Json
$copy=Get-Content "$v/release-copy.json" -Raw|ConvertFrom-Json
if($copy.final.activeVersion -ne '1.1.2' -or $copy.final.remaining -ne 0 -or $backup.schema -ne 16){throw "precheck"}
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
$deadline=(Get-Date).AddSeconds(300)
do {
 $idle=python -B -c "import sqlite3; c=sqlite3.connect('file:data/db/atlas.sqlite?mode=ro',uri=True);print(c.execute('select count(*) from source_runs where status=?',('running',)).fetchone()[0])"
 if($idle -eq '0'){
   $reads=(Invoke-RestMethod 'http://127.0.0.1:8790/api/v1/health' -TimeoutSec 5).search_readers
   if($reads.active -eq 0 -and $reads.waiting -eq 0){break}
   $idle='reads'
 }
 Start-Sleep -Milliseconds 500
}while((Get-Date) -lt $deadline)
if($idle -ne '0'){throw 'collection busy'}
if((Invoke-RestMethod $uri -TimeoutSec 3).instance_id -ne $cur.instance_id){throw "owner changed"}
python -B scripts/p16-checkpoint.py "$v" before
if($LASTEXITCODE -ne 0 -or (Get-Content "$v/before-state.json" -Raw|ConvertFrom-Json).running -ne 0){throw "collection started"}
$reads=(Invoke-RestMethod 'http://127.0.0.1:8790/api/v1/health' -TimeoutSec 5).search_readers
if($reads.active -or $reads.waiting){throw "reads resumed"}
if((Invoke-RestMethod $uri -TimeoutSec 3).instance_id -ne $cur.instance_id){throw "instance changed"}
$t=Get-Date
@{at=$t.ToString("o");running=$idle;pid=$cur.pid}|ConvertTo-Json | Set-Content "$v/switch.json"
Stop-Process -Id $cur.pid -ErrorAction Stop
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