[CmdletBinding()]
param(
    [ValidateRange(0, 65535)][int]$Port = 0,
    [string]$StartupGatePath,
    [string]$StdoutLog,
    [string]$StderrLog
)

$ErrorActionPreference = "Stop"
$utf8 = New-Object System.Text.UTF8Encoding($false)

trap {
    $location = ($_.InvocationInfo.PositionMessage -replace '[\r\n]+', ' ').Trim()
    $line = "Atlas backend runner failed. error=$($_.Exception.Message) location=$location$([Environment]::NewLine)"
    if ($StderrLog) {
        try { [System.IO.File]::AppendAllText($StderrLog, $line, $utf8) } catch {}
    }
    else {
        Write-Error $line
    }
    exit 1
}

$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$serverPath = Join-Path $projectRoot "src\atlasServer.js"
$envFile = Join-Path $projectRoot ".env"
$node = Get-Command node.exe -ErrorAction Stop

if (-not (Test-Path -LiteralPath $serverPath -PathType Leaf)) {
    throw "Atlas server entrypoint was not found: $serverPath"
}
if (($StdoutLog -and -not $StderrLog) -or ($StderrLog -and -not $StdoutLog)) {
    throw "-StdoutLog and -StderrLog must be provided together."
}
if ($StartupGatePath) {
    $gateDeadline = [DateTime]::UtcNow.AddSeconds(5)
    while (-not (Test-Path -LiteralPath $StartupGatePath -PathType Leaf)) {
        if ([DateTime]::UtcNow -ge $gateDeadline) {
            throw "Atlas backend startup gate timed out: $StartupGatePath"
        }
        Start-Sleep -Milliseconds 25
    }
    Remove-Item -LiteralPath $StartupGatePath -Force -ErrorAction SilentlyContinue
}
if ($Port -gt 0) {
    $env:PORT = [string]$Port
}

# The original Tray keeps ownership throughout a staged offline replacement.
# Fail closed if the operator loses the maintenance session.
$maintenance = Join-Path $projectRoot "data\db\.atlas-maintenance"
while (Test-Path -LiteralPath $maintenance -PathType Leaf) {
    try { $gate = Get-Content -LiteralPath $maintenance -Raw -Encoding UTF8 | ConvertFrom-Json }
    catch {
        if (-not (Test-Path -LiteralPath $maintenance)) { break }
        throw "Unreadable maintenance gate. Follow docs/guides/operations.md before starting."
    }
    $owner = Get-Process -Id $gate.owner -ErrorAction SilentlyContinue
    if (!$owner -or $owner.StartTime.ToUniversalTime().Ticks.ToString() -ne $gate.created) {
        if ($gate.phase -eq 'staging') {
            & python -B (Join-Path $PSScriptRoot "stage-capacity.py") recover
            if ($LASTEXITCODE -eq 0) { continue }
        }
        throw "Interrupted Atlas maintenance phase=$($gate.phase). Writer blocked. See docs/guides/operations.md and $maintenance"
    }
    Start-Sleep -Milliseconds 750
}
# The Tray may pass background CPU and I/O priorities to its dedicated runner.
# Restore ordinary scheduling here, before Node and its readers inherit them.
if ($StartupGatePath) {
    try {
        $runner = [System.Diagnostics.Process]::GetCurrentProcess()
        if ($runner.PriorityClass -in 'BelowNormal', 'Idle') {
            $runner.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::Normal
        }
    }
    catch {
        Write-Warning "Atlas runner CPU priority normalization unavailable: $($_.Exception.Message)"
    }
    $python = Get-Command python.exe -ErrorAction SilentlyContinue
    if ($python -and $python.Source -notlike "*\WindowsApps\*") {
        & $python.Source -I -B -c "import os,psutil,sys; p=psutil.Process(os.getppid()); assert p.pid==int(sys.argv[1]); p.ionice(psutil.IOPRIO_NORMAL) if p.ionice()==psutil.IOPRIO_LOW else None" $PID
        if ($LASTEXITCODE -ne 0) { Write-Warning "Optional Atlas runner I/O normalization unavailable" }
    }
}
Set-Location -LiteralPath $projectRoot
$ErrorActionPreference = "Continue"
if ($StdoutLog -and $StderrLog) {
    & $node.Source "--env-file-if-exists=$envFile" $serverPath 1>> $StdoutLog 2>> $StderrLog
}
else {
    & $node.Source "--env-file-if-exists=$envFile" $serverPath
}
$nodeExitCode = $LASTEXITCODE
exit $nodeExitCode
