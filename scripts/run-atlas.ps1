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
