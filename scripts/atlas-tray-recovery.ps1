[CmdletBinding()]
param(
    [string]$TaskName = "Open Intel Atlas",
    [Parameter(Mandatory = $true)][string]$PausePath,
    [Parameter(Mandatory = $true)][string]$LogPath
)

$ErrorActionPreference = "Stop"
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Write-RecoveryLog {
    param([Parameter(Mandatory = $true)][string]$Message)

    try {
        $logRoot = Split-Path -Parent $LogPath
        if (-not (Test-Path -LiteralPath $logRoot -PathType Container)) {
            [void](New-Item -ItemType Directory -Path $logRoot -Force)
        }
        $line = "{0} {1}{2}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss.fff"), $Message, [Environment]::NewLine
        [System.IO.File]::AppendAllText($LogPath, $line, $utf8)
    }
    catch {
        # The recovery decision must not depend on diagnostics being writable.
    }
}

if (Test-Path -LiteralPath $PausePath -PathType Leaf) {
    exit 0
}

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
if ($task.State -eq "Running") {
    exit 0
}

Start-ScheduledTask -TaskName $TaskName
Write-RecoveryLog "Started tray task. task=$TaskName previous_state=$($task.State)"
