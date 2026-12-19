[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$TaskName = "Open Intel Atlas",
    [string]$RecoveryTaskName = "Open Intel Atlas Recovery",
    [switch]$Force,
    [switch]$StartNow,
    [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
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

$runner = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "atlas-scheduled.pyw")).Path
foreach ($file in @("atlas-tray.ps1", "atlas-tray-recovery.ps1")) {
    [void](Resolve-Path -LiteralPath (Join-Path $PSScriptRoot $file))
}
$pythonw = (Get-Command -Name pythonw.exe -CommandType Application -ErrorAction Stop |
    Where-Object { $_.Source -notmatch '\\WindowsApps\\' } | Select-Object -First 1).Source
if (-not $pythonw -or $TaskName -match '[\x00-\x1f"\\*?\[\]]' -or [string]::IsNullOrWhiteSpace($TaskName)) {
    throw "A local pythonw.exe and a literal task name are required."
}

if (($existing -or $existingRecovery) -and -not $Force) {
    throw "One or more Atlas scheduled tasks already exist. Re-run with -Force only if you intend to replace their definitions."
}

$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

$arguments = '-I -B -S "' + $runner + '" tray'
$action = New-ScheduledTaskAction -Execute $pythonw -Argument $arguments -WorkingDirectory $PSScriptRoot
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

$recoveryArguments = '-I -B -S "' + $runner + '" recovery "' + $TaskName + '"'
$recoveryAction = New-ScheduledTaskAction -Execute $pythonw -Argument $recoveryArguments -WorkingDirectory $PSScriptRoot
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
