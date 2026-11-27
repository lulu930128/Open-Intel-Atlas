[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$TaskName = "Open Intel Atlas",
    [string]$RecoveryTaskName = "Open Intel Atlas Recovery",
    [switch]$Force,
    [switch]$StartNow,
    [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
$windowsPowerShell = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
$existingRecovery = Get-ScheduledTask -TaskName $RecoveryTaskName -ErrorAction SilentlyContinue

if ($Uninstall) {
    if ($StartNow -or $Force) {
        throw "-Uninstall cannot be combined with -StartNow or -Force."
    }
    if (-not $existing -and -not $existingRecovery) {
        Write-Output "Scheduled tasks '$TaskName' and '$RecoveryTaskName' are not installed."
        exit 0
    }
    if ($existingRecovery -and $PSCmdlet.ShouldProcess($RecoveryTaskName, "Unregister Atlas tray recovery task")) {
        Unregister-ScheduledTask -TaskName $RecoveryTaskName -Confirm:$false
        Write-Output "Scheduled task '$RecoveryTaskName' was removed."
    }
    if ($existing -and $PSCmdlet.ShouldProcess($TaskName, "Unregister Atlas logon task")) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Output "Scheduled task '$TaskName' was removed. A currently running tray is not stopped."
    }
    exit 0
}

$runner = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "atlas-tray.ps1")).Path
$recoveryRunner = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "atlas-tray-recovery.ps1")).Path
$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$pausePath = Join-Path $projectRoot "data\runtime\atlas-tray.paused"
$recoveryLogPath = Join-Path $projectRoot "data\logs\atlas-tray-recovery.log"

if (($existing -or $existingRecovery) -and -not $Force) {
    throw "One or more Atlas scheduled tasks already exist. Re-run with -Force only if you intend to replace their definitions."
}

$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

$arguments = "-NoLogo -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$runner`""
$action = New-ScheduledTaskAction -Execute $windowsPowerShell -Argument $arguments -WorkingDirectory (Split-Path -Parent $runner)
$logonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet `
    -MultipleInstances IgnoreNew `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -StartWhenAvailable `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -DontStopOnIdleEnd
$task = New-ScheduledTask -Action $action -Trigger $logonTrigger -Principal $principal -Settings $settings `
    -Description "Run the Open Intel Atlas tray at user logon; the tray owns the local backend lifecycle."

$recoveryArguments = "-NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$recoveryRunner`" -TaskName `"$TaskName`" -PausePath `"$pausePath`" -LogPath `"$recoveryLogPath`""
$recoveryAction = New-ScheduledTaskAction -Execute $windowsPowerShell -Argument $recoveryArguments -WorkingDirectory (Split-Path -Parent $recoveryRunner)
$recoveryTrigger = New-ScheduledTaskTrigger `
    -Once `
    -At ((Get-Date).AddMinutes(1)) `
    -RepetitionInterval (New-TimeSpan -Minutes 1)
$recoverySettings = New-ScheduledTaskSettingsSet `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 1) `
    -StartWhenAvailable `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -DontStopOnIdleEnd
$recoveryTask = New-ScheduledTask -Action $recoveryAction -Trigger $recoveryTrigger -Principal $principal -Settings $recoverySettings `
    -Description "Recover the Open Intel Atlas tray after an unexpected exit without becoming a backend owner."

if ($PSCmdlet.ShouldProcess($TaskName, "Register Atlas tray logon task")) {
    Register-ScheduledTask -TaskName $TaskName -InputObject $task -Force:$Force | Out-Null
}
if ($PSCmdlet.ShouldProcess($RecoveryTaskName, "Register Atlas tray recovery task")) {
    Register-ScheduledTask -TaskName $RecoveryTaskName -InputObject $recoveryTask -Force:$Force | Out-Null
}
if ($StartNow -and $PSCmdlet.ShouldProcess($TaskName, "Start Atlas tray logon task")) {
    Start-ScheduledTask -TaskName $TaskName
}

Get-ScheduledTask -TaskName @($TaskName, $RecoveryTaskName) -ErrorAction SilentlyContinue |
    Select-Object TaskName, State, Author
