[CmdletBinding()]
param(
    [switch]$SelfTest,
    [switch]$NoAutoStart,
    [switch]$OpenDashboard,
    [ValidateRange(0, 300)]
    [int]$SmokeTestSeconds = 0
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

if (-not ("OpenIntelAtlas.TrayNative" -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace OpenIntelAtlas
{
    public sealed class TrayNative : NativeWindow, IDisposable
    {
        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        private static extern int RegisterWindowMessage(string lpString);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool DestroyIcon(IntPtr hIcon);

        private readonly int taskbarCreatedMessage;
        public event EventHandler TaskbarCreated;

        public int TaskbarCreatedMessage { get { return taskbarCreatedMessage; } }

        public TrayNative()
        {
            taskbarCreatedMessage = RegisterWindowMessage("TaskbarCreated");
            CreateHandle(new CreateParams());
        }

        protected override void WndProc(ref Message message)
        {
            if (message.Msg == taskbarCreatedMessage)
            {
                EventHandler handler = TaskbarCreated;
                if (handler != null) handler(this, EventArgs.Empty);
            }
            base.WndProc(ref message);
        }

        public void Dispose()
        {
            DestroyHandle();
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct JobObjectBasicLimitInformation
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct IoCounters
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct JobObjectExtendedLimitInformation
    {
        public JobObjectBasicLimitInformation BasicLimitInformation;
        public IoCounters IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    public sealed class KillOnCloseJob : IDisposable
    {
        private const uint JobObjectLimitKillOnJobClose = 0x00002000;
        private const int JobObjectExtendedLimitInformationClass = 9;
        private IntPtr handle;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr jobAttributes, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetInformationJobObject(
            IntPtr job,
            int informationClass,
            IntPtr information,
            uint informationLength
        );

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CloseHandle(IntPtr value);

        public bool IsOpen { get { return handle != IntPtr.Zero; } }

        public KillOnCloseJob()
        {
            handle = CreateJobObject(IntPtr.Zero, null);
            if (handle == IntPtr.Zero)
            {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "Could not create the Atlas backend job object.");
            }

            JobObjectExtendedLimitInformation limits = new JobObjectExtendedLimitInformation();
            limits.BasicLimitInformation.LimitFlags = JobObjectLimitKillOnJobClose;
            int length = Marshal.SizeOf(typeof(JobObjectExtendedLimitInformation));
            IntPtr buffer = Marshal.AllocHGlobal(length);
            try
            {
                Marshal.StructureToPtr(limits, buffer, false);
                if (!SetInformationJobObject(handle, JobObjectExtendedLimitInformationClass, buffer, (uint)length))
                {
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "Could not configure the Atlas backend job object.");
                }
            }
            catch
            {
                CloseHandle(handle);
                handle = IntPtr.Zero;
                throw;
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }

        public void AddProcess(IntPtr processHandle)
        {
            if (handle == IntPtr.Zero)
            {
                throw new ObjectDisposedException("KillOnCloseJob");
            }
            if (!AssignProcessToJobObject(handle, processHandle))
            {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "Could not assign the Atlas backend to the tray job object.");
            }
        }

        public void Dispose()
        {
            if (handle != IntPtr.Zero)
            {
                CloseHandle(handle);
                handle = IntPtr.Zero;
            }
            GC.SuppressFinalize(this);
        }

        ~KillOnCloseJob()
        {
            Dispose();
        }
    }
}
"@ -ReferencedAssemblies @("System.Windows.Forms")
}

$script:AppName = "Open Intel Atlas"
$script:ProjectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$script:ServerPath = Join-Path $script:ProjectRoot "src\atlasServer.js"
$script:BackendRunnerPath = Join-Path $PSScriptRoot "run-atlas.ps1"
$script:EnvPath = Join-Path $script:ProjectRoot ".env"
$script:IconPath = Join-Path $script:ProjectRoot "manosaba_icon_56x56_under10KB.png"
$script:LogRoot = Join-Path $script:ProjectRoot "data\logs"
$script:TrayLogPath = Join-Path $script:LogRoot "atlas-tray.log"
$script:RuntimeRoot = Join-Path $script:ProjectRoot "data\runtime"
$script:RecoveryPausePath = Join-Path $script:RuntimeRoot "atlas-tray.paused"
$script:PortStatePath = Join-Path $script:RuntimeRoot "atlas-port.json"
$script:MutexName = "Local\OpenIntelAtlasTray"
$script:ActivationEventName = "Local\OpenIntelAtlasTrayActivate"
$script:OpenDashboardEventName = "Local\OpenIntelAtlasTrayOpenDashboard"
$script:Utf8 = New-Object System.Text.UTF8Encoding($false)
$script:AtlasProcess = $null
$script:ExpectedStop = $false
$script:IsShuttingDown = $false
$script:RestartDueUtc = $null
$script:ConsecutiveExits = 0
$script:LastHealthProbeUtc = [DateTime]::MinValue
$script:LastHealthOk = $false
$script:LastHealthVersion = $null
$script:StartedAtUtc = $null
$script:NotifyIcon = $null
$script:Menu = $null
$script:Timer = $null
$script:TaskbarListener = $null
$script:TrayIcon = $null
$script:BackendJob = $null
$script:Mutex = $null
$script:OwnsMutex = $false
$script:ActivationEvent = $null
$script:OpenDashboardEvent = $null
$script:AutoStart = -not $NoAutoStart
$script:OpenDashboardWhenHealthy = [bool]$OpenDashboard
$script:SmokeDeadlineUtc = if ($SmokeTestSeconds -gt 0) { [DateTime]::UtcNow.AddSeconds($SmokeTestSeconds) } else { $null }

function Get-DotEnvValue {
    param([Parameter(Mandatory = $true)][string]$Name)

    if (-not (Test-Path -LiteralPath $script:EnvPath -PathType Leaf)) {
        return $null
    }

    foreach ($line in [System.IO.File]::ReadAllLines($script:EnvPath, [System.Text.Encoding]::UTF8)) {
        if ($line -notmatch '^\s*([^#=\s]+)\s*=\s*(.*)$') {
            continue
        }
        if ($matches[1] -ne $Name) {
            continue
        }

        $value = $matches[2].Trim()
        if ($value.Length -ge 2) {
            $first = $value.Substring(0, 1)
            $last = $value.Substring($value.Length - 1, 1)
            if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) {
                $value = $value.Substring(1, $value.Length - 2)
            }
        }
        return $value
    }

    return $null
}

$configuredPort = [Environment]::GetEnvironmentVariable("PORT", "Process")
if ([string]::IsNullOrWhiteSpace($configuredPort)) {
    $configuredPort = Get-DotEnvValue -Name "PORT"
}
$portValue = 8790
$parsedPort = 0
if ($null -ne $configuredPort -and [int]::TryParse($configuredPort, [ref]$parsedPort) -and $parsedPort -ge 1 -and $parsedPort -le 65535) {
    $portValue = $parsedPort
}
$script:ConfiguredPort = $portValue
$script:Port = $portValue
$script:PortSelectionReason = "configured"
$script:BaseUrl = "http://127.0.0.1:$($script:Port)"
$script:HealthUrl = "$($script:BaseUrl)/api/v1/health"

function Ensure-LogDirectory {
    if (-not (Test-Path -LiteralPath $script:LogRoot -PathType Container)) {
        [void](New-Item -ItemType Directory -Path $script:LogRoot -Force)
    }
}

function Ensure-RuntimeDirectory {
    if (-not (Test-Path -LiteralPath $script:RuntimeRoot -PathType Container)) {
        [void](New-Item -ItemType Directory -Path $script:RuntimeRoot -Force)
    }
}

function Set-RecoveryPause {
    try {
        Ensure-RuntimeDirectory
        [System.IO.File]::WriteAllText(
            $script:RecoveryPausePath,
            ([DateTimeOffset]::Now.ToString("o") + [Environment]::NewLine),
            $script:Utf8
        )
        Write-TrayLog "Automatic recovery paused by tray exit. path=$($script:RecoveryPausePath)"
    }
    catch {
        Write-TrayLog "Could not persist automatic recovery pause. error=$($_.Exception.Message)" "ERROR"
        throw
    }
}

function Clear-RecoveryPause {
    if (-not (Test-Path -LiteralPath $script:RecoveryPausePath -PathType Leaf)) {
        return
    }
    try {
        Remove-Item -LiteralPath $script:RecoveryPausePath -Force
        Write-TrayLog "Automatic recovery pause cleared. path=$($script:RecoveryPausePath)"
    }
    catch {
        Write-TrayLog "Could not clear automatic recovery pause. error=$($_.Exception.Message)" "ERROR"
        throw
    }
}

function Write-TrayLog {
    param(
        [Parameter(Mandatory = $true)][string]$Message,
        [ValidateSet("INFO", "WARN", "ERROR")][string]$Level = "INFO"
    )

    try {
        Ensure-LogDirectory
        $line = "{0} [{1}] {2}{3}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss.fff"), $Level, $Message, [Environment]::NewLine
        [System.IO.File]::AppendAllText($script:TrayLogPath, $line, $script:Utf8)
    }
    catch {
        # Logging must never terminate the tray lifecycle.
    }
}

function Get-AtlasPortAvailability {
    param([Parameter(Mandatory = $true)][ValidateRange(1, 65535)][int]$Port)

    $probe = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
    try {
        $probe.Start()
        return [pscustomobject]@{
            Port = $Port
            State = "available"
            SocketError = $null
            Error = $null
        }
    }
    catch [System.Net.Sockets.SocketException] {
        $socketError = $_.Exception.SocketErrorCode.ToString()
        $state = switch ($socketError) {
            "AddressAlreadyInUse" { "occupied" }
            "AccessDenied" { "reserved" }
            default { "unavailable" }
        }
        return [pscustomobject]@{
            Port = $Port
            State = $state
            SocketError = $socketError
            Error = $_.Exception.Message
        }
    }
    catch {
        return [pscustomobject]@{
            Port = $Port
            State = "unavailable"
            SocketError = $null
            Error = $_.Exception.Message
        }
    }
    finally {
        try { $probe.Stop() } catch {}
    }
}

function Get-AtlasFallbackPorts {
    $configured = [Environment]::GetEnvironmentVariable("ATLAS_PORT_FALLBACKS", "Process")
    if ([string]::IsNullOrWhiteSpace($configured)) {
        $configured = Get-DotEnvValue -Name "ATLAS_PORT_FALLBACKS"
    }

    $ports = New-Object System.Collections.Generic.List[int]
    if (-not [string]::IsNullOrWhiteSpace($configured)) {
        foreach ($entry in ($configured -split '[,;\s]+')) {
            $candidate = 0
            if ([int]::TryParse($entry, [ref]$candidate) -and $candidate -ge 1 -and $candidate -le 65535) {
                if (-not $ports.Contains($candidate)) {
                    $ports.Add($candidate)
                }
            }
        }
    }

    if ($ports.Count -eq 0) {
        foreach ($candidate in 8890..8899) {
            $ports.Add($candidate)
        }
    }
    return $ports.ToArray()
}

function Get-PersistedAtlasPort {
    if (-not (Test-Path -LiteralPath $script:PortStatePath -PathType Leaf)) {
        return $null
    }
    try {
        $state = Get-Content -LiteralPath $script:PortStatePath -Raw -Encoding UTF8 | ConvertFrom-Json
        $persistedPort = 0
        if ([int]::TryParse([string]$state.selected_port, [ref]$persistedPort) -and $persistedPort -ge 1 -and $persistedPort -le 65535) {
            return $persistedPort
        }
    }
    catch {
        Write-TrayLog "Ignoring invalid persisted port state. path=$($script:PortStatePath) error=$($_.Exception.Message)" "WARN"
    }
    return $null
}

function Set-AtlasPort {
    param(
        [Parameter(Mandatory = $true)][ValidateRange(1, 65535)][int]$Port,
        [Parameter(Mandatory = $true)][string]$Reason,
        [switch]$Persist
    )

    $script:Port = $Port
    $script:PortSelectionReason = $Reason
    $script:BaseUrl = "http://127.0.0.1:$Port"
    $script:HealthUrl = "$($script:BaseUrl)/api/v1/health"

    if ($Persist) {
        try {
            Ensure-RuntimeDirectory
            $state = [ordered]@{
                configured_port = $script:ConfiguredPort
                selected_port = $script:Port
                reason = $script:PortSelectionReason
                updated_at = [DateTimeOffset]::Now.ToString("o")
            }
            [System.IO.File]::WriteAllText(
                $script:PortStatePath,
                (($state | ConvertTo-Json -Depth 3) + [Environment]::NewLine),
                $script:Utf8
            )
        }
        catch {
            Write-TrayLog "Could not persist selected Atlas port. path=$($script:PortStatePath) error=$($_.Exception.Message)" "WARN"
        }
    }
}

function Select-AtlasStartupPort {
    param(
        [string]$Reason = "startup",
        [switch]$Persist
    )

    $persistedPort = Get-PersistedAtlasPort
    if ($null -ne $persistedPort -and $persistedPort -ne $script:ConfiguredPort) {
        $persistedState = Get-AtlasPortAvailability -Port $persistedPort
        if ($persistedState.State -eq "occupied") {
            Set-AtlasPort -Port $persistedPort -Reason "persisted-occupied" -Persist:$Persist
            Write-TrayLog "Persisted Atlas port still has a listener; refusing to select another port. configured_port=$($script:ConfiguredPort) persisted_port=$persistedPort reason=$Reason" "WARN"
            return $persistedState
        }
    }

    $configuredState = Get-AtlasPortAvailability -Port $script:ConfiguredPort
    if ($configuredState.State -eq "available" -or $configuredState.State -eq "occupied") {
        Set-AtlasPort -Port $script:ConfiguredPort -Reason "configured-$($configuredState.State)" -Persist:$Persist
        return $configuredState
    }

    $candidates = New-Object System.Collections.Generic.List[int]
    if ($null -ne $persistedPort -and $persistedPort -ne $script:ConfiguredPort) {
        $candidates.Add([int]$persistedPort)
    }
    foreach ($candidate in (Get-AtlasFallbackPorts)) {
        if ($candidate -ne $script:ConfiguredPort -and -not $candidates.Contains($candidate)) {
            $candidates.Add($candidate)
        }
    }

    foreach ($candidate in $candidates) {
        $candidateState = Get-AtlasPortAvailability -Port $candidate
        if ($candidateState.State -eq "available") {
            Set-AtlasPort -Port $candidate -Reason "fallback-$($configuredState.State)" -Persist:$Persist
            Write-TrayLog "Configured port unavailable; selected bounded fallback. configured_port=$($script:ConfiguredPort) configured_state=$($configuredState.State) selected_port=$candidate reason=$Reason" "WARN"
            return $candidateState
        }
    }

    Set-AtlasPort -Port $script:ConfiguredPort -Reason "configured-$($configuredState.State)"
    Write-TrayLog "No Atlas port is available from the bounded candidate list. configured_port=$($script:ConfiguredPort) configured_state=$($configuredState.State) fallback_ports=$((Get-AtlasFallbackPorts) -join ',') reason=$Reason" "ERROR"
    return $configuredState
}

function New-AtlasTrayIcon {
    if (-not (Test-Path -LiteralPath $script:IconPath -PathType Leaf)) {
        throw "Tray icon was not found: $($script:IconPath)"
    }

    $image = [System.Drawing.Image]::FromFile($script:IconPath)
    $bitmap = $null
    $handle = [IntPtr]::Zero
    try {
        $bitmap = New-Object System.Drawing.Bitmap -ArgumentList $image
        $handle = $bitmap.GetHicon()
        return ([System.Drawing.Icon]::FromHandle($handle)).Clone()
    }
    finally {
        if ($handle -ne [IntPtr]::Zero) {
            [void][OpenIntelAtlas.TrayNative]::DestroyIcon($handle)
        }
        if ($null -ne $bitmap) {
            $bitmap.Dispose()
        }
        $image.Dispose()
    }
}

function Get-NodeExecutable {
    $command = Get-Command node.exe -ErrorAction Stop
    return $command.Source
}

function Test-OwnedAtlasRunning {
    if ($null -eq $script:AtlasProcess) {
        return $false
    }
    try {
        return -not $script:AtlasProcess.HasExited
    }
    catch {
        return $false
    }
}

function Test-AtlasTcpListener {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $connect = $client.BeginConnect("127.0.0.1", $script:Port, $null, $null)
        if (-not $connect.AsyncWaitHandle.WaitOne(400)) {
            return $false
        }
        $client.EndConnect($connect)
        return $true
    }
    catch {
        return $false
    }
    finally {
        $client.Dispose()
    }
}

function Get-AtlasHealth {
    try {
        $health = Invoke-RestMethod -Uri $script:HealthUrl -Method Get -TimeoutSec 2 -ErrorAction Stop
        if ($null -ne $health -and $health.ok -eq $true) {
            return [pscustomobject]@{
                Ok = $true
                Version = [string]$health.version
                Error = $null
            }
        }
        return [pscustomobject]@{ Ok = $false; Version = $null; Error = "Health response did not report ok=true." }
    }
    catch {
        return [pscustomobject]@{ Ok = $false; Version = $null; Error = $_.Exception.Message }
    }
}

function Set-TrayStatus {
    param([Parameter(Mandatory = $true)][string]$Text)

    if ($null -ne $script:StatusItem) {
        $script:StatusItem.Text = "狀態：$Text"
    }
    if ($null -ne $script:NotifyIcon) {
        $tooltip = "$($script:AppName)：$Text"
        if ($tooltip.Length -gt 63) {
            $tooltip = $tooltip.Substring(0, 63)
        }
        $script:NotifyIcon.Text = $tooltip
    }
}

function Show-TrayMessage {
    param(
        [Parameter(Mandatory = $true)][string]$Message,
        [System.Windows.Forms.ToolTipIcon]$Icon = [System.Windows.Forms.ToolTipIcon]::Info,
        [int]$DurationMilliseconds = 4000
    )

    if ($null -eq $script:NotifyIcon -or $script:IsShuttingDown) {
        return
    }
    try {
        $script:NotifyIcon.ShowBalloonTip($DurationMilliseconds, $script:AppName, $Message, $Icon)
    }
    catch {
        Write-TrayLog "Notification failed. error=$($_.Exception.Message)" "WARN"
    }
}

function Update-MenuOwnership {
    $owned = Test-OwnedAtlasRunning
    $portState = Get-AtlasPortAvailability -Port $script:Port
    $portOccupied = $portState.State -eq "occupied"
    if ($null -ne $script:StopItem) {
        $script:StopItem.Enabled = $owned
    }
    if ($null -ne $script:RestartItem) {
        $script:RestartItem.Enabled = $owned -or -not $portOccupied
    }
    if ($null -ne $script:StartItem) {
        $script:StartItem.Enabled = -not $owned -and -not $portOccupied
    }
}

function Start-AtlasServer {
    param([string]$Reason = "tray")

    if (Test-OwnedAtlasRunning) {
        Set-TrayStatus "執行中（托盤管理）"
        return $true
    }

    $portState = Get-AtlasPortAvailability -Port $script:Port
    if ($portState.State -eq "reserved" -or $portState.State -eq "unavailable") {
        $portState = Select-AtlasStartupPort -Reason $Reason -Persist
    }

    if ($portState.State -eq "occupied") {
        $health = Get-AtlasHealth
        $text = if ($health.Ok) { "外部執行中（v$($health.Version)）" } else { "Port $($script:Port) 已被外部程序使用" }
        Set-TrayStatus $text
        Write-TrayLog "Refusing duplicate backend start; port is occupied. port=$($script:Port) state=$($portState.State) socket_error=$($portState.SocketError) healthy=$($health.Ok)" "WARN"
        Show-TrayMessage "Port $($script:Port) 已由其他程序使用；托盤不會接管或停止它。" ([System.Windows.Forms.ToolTipIcon]::Warning) 6000
        Update-MenuOwnership
        return $false
    }

    if ($portState.State -ne "available") {
        Set-TrayStatus "找不到可用 Port"
        Write-TrayLog "Backend start blocked because no bounded port candidate is available. port=$($script:Port) state=$($portState.State) socket_error=$($portState.SocketError) error=$($portState.Error)" "ERROR"
        Show-TrayMessage "設定 Port 與備援 Port 都無法使用，請查看 log。" ([System.Windows.Forms.ToolTipIcon]::Error) 6000
        Update-MenuOwnership
        return $false
    }

    if (-not (Test-Path -LiteralPath $script:ServerPath -PathType Leaf)) {
        Set-TrayStatus "找不到後端 entrypoint"
        Write-TrayLog "Backend entrypoint missing. path=$($script:ServerPath)" "ERROR"
        return $false
    }
    if (-not (Test-Path -LiteralPath $script:BackendRunnerPath -PathType Leaf)) {
        Set-TrayStatus "找不到後端 launcher"
        Write-TrayLog "Backend runner missing. path=$($script:BackendRunnerPath)" "ERROR"
        return $false
    }

    [void](Get-NodeExecutable)
    Ensure-LogDirectory
    Ensure-RuntimeDirectory
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
    $serverLog = Join-Path $script:LogRoot "atlas-server-$stamp.stdout.log"
    $serverErrorLog = Join-Path $script:LogRoot "atlas-server-$stamp.stderr.log"
    $startupGatePath = Join-Path $script:RuntimeRoot ("atlas-backend-start-{0}.gate" -f [Guid]::NewGuid().ToString("N"))
    $process = $null
    try {
        $windowsPowerShell = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
        $startInfo = New-Object System.Diagnostics.ProcessStartInfo
        $startInfo.FileName = $windowsPowerShell
        $startInfo.Arguments = "-NoLogo -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$($script:BackendRunnerPath)`" -Port $($script:Port) -StartupGatePath `"$startupGatePath`" -StdoutLog `"$serverLog`" -StderrLog `"$serverErrorLog`""
        $startInfo.WorkingDirectory = $script:ProjectRoot
        $startInfo.UseShellExecute = $false
        $startInfo.CreateNoWindow = $true
        $startInfo.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
        $process = New-Object System.Diagnostics.Process
        $process.StartInfo = $startInfo
        if (-not $process.Start()) {
            throw "Backend runner process did not start."
        }
        if ($null -eq $script:BackendJob) {
            throw "Atlas backend job object is not initialized."
        }
        try {
            $script:BackendJob.AddProcess($process.Handle)
        }
        catch {
            $assignmentError = $_.Exception.Message
            try {
                if (-not $process.HasExited) {
                    $process.Kill()
                    [void]$process.WaitForExit(5000)
                }
            }
            catch {
                Write-TrayLog "New backend cleanup failed after job assignment error. owner_pid=$($process.Id) error=$($_.Exception.Message)" "ERROR"
            }
            throw "Backend ownership binding failed. $assignmentError"
        }
        [System.IO.File]::WriteAllText($startupGatePath, "go", $script:Utf8)
        $script:AtlasProcess = $process
        $script:ExpectedStop = $false
        $script:RestartDueUtc = $null
        $script:StartedAtUtc = [DateTime]::UtcNow
        $script:LastHealthProbeUtc = [DateTime]::MinValue
        Write-TrayLog "Backend process started. owner_pid=$($process.Id) reason=$Reason ownership=job-kill-on-close port=$($script:Port) port_selection=$($script:PortSelectionReason) stdout=$serverLog stderr=$serverErrorLog"
        Set-TrayStatus "啟動中（Port $($script:Port)）"
        Update-MenuOwnership
        return $true
    }
    catch {
        if ($null -ne $process) {
            try {
                if (-not $process.HasExited) {
                    $process.Kill()
                    [void]$process.WaitForExit(5000)
                }
            }
            catch {}
            try { $process.Dispose() } catch {}
        }
        if (Test-Path -LiteralPath $startupGatePath -PathType Leaf) {
            Remove-Item -LiteralPath $startupGatePath -Force -ErrorAction SilentlyContinue
        }
        $script:AtlasProcess = $null
        $failureLocation = ($_.InvocationInfo.PositionMessage -replace '[\r\n]+', ' ').Trim()
        $failureStack = ($_.ScriptStackTrace -replace '[\r\n]+', ' ').Trim()
        Write-TrayLog "Backend start failed. error_type=$($_.Exception.GetType().FullName) error=$($_.Exception.Message) location=$failureLocation stack=$failureStack" "ERROR"
        Set-TrayStatus "啟動失敗"
        Show-TrayMessage "Atlas 後端無法啟動，請查看 log。" ([System.Windows.Forms.ToolTipIcon]::Error) 6000
        return $false
    }
}

function Complete-AtlasProcess {
    if ($null -eq $script:AtlasProcess) {
        return
    }
    try {
        if (-not $script:AtlasProcess.HasExited) {
            return
        }
    }
    catch {
        return
    }

    $exitCode = $null
    try {
        $exitCode = $script:AtlasProcess.ExitCode
    }
    catch {
        Write-TrayLog "Could not read backend exit code. error=$($_.Exception.Message)" "WARN"
    }

    $wasExpected = $script:ExpectedStop
    $ownerPid = $script:AtlasProcess.Id
    $script:AtlasProcess.Dispose()
    $script:AtlasProcess = $null
    $script:ExpectedStop = $false
    $script:LastHealthOk = $false
    Write-TrayLog "Backend process exited. owner_pid=$ownerPid exit_code=$exitCode expected=$wasExpected"

    if ($wasExpected -or $script:IsShuttingDown -or -not $script:AutoStart) {
        Set-TrayStatus "已停止"
        Update-MenuOwnership
        return
    }

    $script:ConsecutiveExits++
    $backoffSeconds = [Math]::Min(60, 5 * [Math]::Pow(2, [Math]::Min(4, $script:ConsecutiveExits - 1)))
    $script:RestartDueUtc = [DateTime]::UtcNow.AddSeconds($backoffSeconds)
    Set-TrayStatus "異常停止，$([int]$backoffSeconds) 秒後重試"
    Write-TrayLog "Backend restart scheduled. failures=$($script:ConsecutiveExits) backoff_seconds=$backoffSeconds" "WARN"
    Update-MenuOwnership
}

function Stop-AtlasServer {
    param([string]$Reason = "tray-menu")

    if (-not (Test-OwnedAtlasRunning)) {
        Complete-AtlasProcess
        if ((Get-AtlasPortAvailability -Port $script:Port).State -eq "occupied") {
            Set-TrayStatus "外部執行中（不由托盤停止）"
            Show-TrayMessage "目前的 Atlas 後端不是由此托盤啟動，因此不會停止它。" ([System.Windows.Forms.ToolTipIcon]::Warning) 6000
        }
        else {
            Set-TrayStatus "已停止"
        }
        Update-MenuOwnership
        return
    }

    $script:ExpectedStop = $true
    $script:RestartDueUtc = $null
    $ownerPid = $script:AtlasProcess.Id
    Write-TrayLog "Stopping owned backend process tree. owner_pid=$ownerPid reason=$Reason"
    $taskkill = Join-Path $env:SystemRoot "System32\taskkill.exe"

    try {
        [void](Start-Process -FilePath $taskkill -ArgumentList @("/PID", "$ownerPid", "/T", "/F") -Wait -PassThru -WindowStyle Hidden)
        $deadline = [DateTime]::UtcNow.AddSeconds(5)
        do {
            $ownerStillExists = $null -ne (Get-Process -Id $ownerPid -ErrorAction SilentlyContinue)
            if (-not $ownerStillExists) { break }
            Start-Sleep -Milliseconds 200
        } while ([DateTime]::UtcNow -lt $deadline)
        if ($ownerStillExists) {
            throw "Owned process $ownerPid still exists after bounded stop attempts."
        }
    }
    catch {
        Write-TrayLog "Owned backend stop failed. owner_pid=$ownerPid error=$($_.Exception.Message)" "ERROR"
        Show-TrayMessage "無法停止托盤管理的 Atlas 後端，請查看 log。" ([System.Windows.Forms.ToolTipIcon]::Error) 6000
        return
    }

    try { $script:AtlasProcess.Dispose() } catch {}
    $script:AtlasProcess = $null
    $script:ExpectedStop = $false
    $script:LastHealthOk = $false
    Write-TrayLog "Owned backend process tree stopped. owner_pid=$ownerPid reason=$Reason"
    Set-TrayStatus "已停止"
    Update-MenuOwnership
}

function Restart-AtlasServer {
    if (Test-OwnedAtlasRunning) {
        Stop-AtlasServer -Reason "restart"
    }
    elseif ((Get-AtlasPortAvailability -Port $script:Port).State -eq "occupied") {
        Show-TrayMessage "Port $($script:Port) 由外部程序使用；托盤不會重啟它。" ([System.Windows.Forms.ToolTipIcon]::Warning) 6000
        return
    }
    $script:ConsecutiveExits = 0
    [void](Start-AtlasServer -Reason "restart")
}

function Refresh-AtlasStatus {
    $script:LastHealthProbeUtc = [DateTime]::UtcNow
    $health = Get-AtlasHealth
    $portState = Get-AtlasPortAvailability -Port $script:Port
    $script:LastHealthOk = $health.Ok
    $script:LastHealthVersion = $health.Version

    if ($health.Ok) {
        if (Test-OwnedAtlasRunning) {
            Set-TrayStatus "正常（v$($health.Version)）"
            if ($null -ne $script:StartedAtUtc -and ([DateTime]::UtcNow - $script:StartedAtUtc).TotalSeconds -ge 10) {
                $script:ConsecutiveExits = 0
            }
        }
        else {
            Set-TrayStatus "外部執行中（v$($health.Version)）"
        }
    }
    elseif (Test-OwnedAtlasRunning) {
        $ageSeconds = if ($null -ne $script:StartedAtUtc) { ([DateTime]::UtcNow - $script:StartedAtUtc).TotalSeconds } else { 999 }
        if ($ageSeconds -lt 15) {
            Set-TrayStatus "啟動中"
        }
        else {
            Set-TrayStatus "程序執行中，API 尚未就緒"
        }
    }
    elseif ($portState.State -eq "occupied") {
        Set-TrayStatus "Port $($script:Port) 被占用，health 失敗"
    }
    elseif ($portState.State -eq "reserved") {
        Set-TrayStatus "Port $($script:Port) 被 Windows 保留"
    }
    elseif ($portState.State -eq "unavailable") {
        Set-TrayStatus "Port $($script:Port) 無法使用"
    }
    else {
        Set-TrayStatus "已停止"
    }

    if ($health.Ok -and $script:OpenDashboardWhenHealthy) {
        $script:OpenDashboardWhenHealthy = $false
        Write-TrayLog "Opening dashboard after healthy manual-launch request. url=$($script:BaseUrl)"
        Open-AtlasDashboard
    }
    Update-MenuOwnership
    return $health
}

function Open-AtlasDashboard {
    try {
        Start-Process -FilePath $script:BaseUrl | Out-Null
    }
    catch {
        Write-TrayLog "Could not open dashboard. url=$($script:BaseUrl) error=$($_.Exception.Message)" "ERROR"
        Show-TrayMessage "無法開啟 Atlas 介面。" ([System.Windows.Forms.ToolTipIcon]::Error)
    }
}

function Open-AtlasLogFolder {
    try {
        Ensure-LogDirectory
        Start-Process -FilePath "explorer.exe" -ArgumentList "`"$($script:LogRoot)`"" | Out-Null
    }
    catch {
        Write-TrayLog "Could not open log folder. error=$($_.Exception.Message)" "ERROR"
    }
}

function Restore-TrayIcon {
    param([Parameter(Mandatory = $true)][string]$Reason)

    if ($script:IsShuttingDown -or $null -eq $script:NotifyIcon) {
        return
    }
    try {
        $script:NotifyIcon.Visible = $false
        $script:NotifyIcon.Icon = $script:TrayIcon
        $script:NotifyIcon.Visible = $true
        Write-TrayLog "Tray icon re-registered. reason=$Reason"
    }
    catch {
        Write-TrayLog "Tray icon re-registration failed. reason=$Reason error=$($_.Exception.Message)" "ERROR"
    }
}

if ($SelfTest) {
    $configuredPortState = Get-AtlasPortAvailability -Port $script:ConfiguredPort
    $selectedPortState = Select-AtlasStartupPort -Reason "self-test"
    $icon = $null
    $backendJob = $null
    $jobProbe = $null
    $iconLoaded = $false
    $backendJobReady = $false
    $backendJobAssignment = $false
    $backendJobKillOnClose = $false
    try {
        $icon = New-AtlasTrayIcon
        $iconLoaded = $null -ne $icon
        $backendJob = New-Object OpenIntelAtlas.KillOnCloseJob
        $backendJobReady = $backendJob.IsOpen
        $jobProbe = Start-Process `
            -FilePath (Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe") `
            -ArgumentList @("-NoLogo", "-NoProfile", "-Command", "Start-Sleep -Seconds 30") `
            -WindowStyle Hidden `
            -PassThru
        $backendJob.AddProcess($jobProbe.Handle)
        $backendJobAssignment = $true
        $backendJob.Dispose()
        $backendJob = $null
        $backendJobKillOnClose = $jobProbe.WaitForExit(5000)
    }
    finally {
        if ($null -ne $backendJob) { $backendJob.Dispose() }
        if ($null -ne $jobProbe) {
            try {
                if (-not $jobProbe.HasExited) {
                    $jobProbe.Kill()
                    [void]$jobProbe.WaitForExit(5000)
                }
            }
            catch {}
            $jobProbe.Dispose()
        }
        if ($null -ne $icon) { $icon.Dispose() }
    }

    $checks = [ordered]@{
        project_root = $script:ProjectRoot
        server_exists = Test-Path -LiteralPath $script:ServerPath -PathType Leaf
        icon_path = $script:IconPath
        icon_loaded = $iconLoaded
        node_path = Get-NodeExecutable
        windows_forms_loaded = $null -ne ("System.Windows.Forms.NotifyIcon" -as [type])
        taskbar_listener_loaded = $null -ne ("OpenIntelAtlas.TrayNative" -as [type])
        backend_job_ready = $backendJobReady
        backend_job_assignment = $backendJobAssignment
        backend_job_kill_on_close = $backendJobKillOnClose
        configured_port = $script:ConfiguredPort
        configured_port_state = $configuredPortState.State
        selected_port = $script:Port
        selected_port_state = $selectedPortState.State
        port_selection_reason = $script:PortSelectionReason
        health_url = $script:HealthUrl
    }
    $success = -not ($checks.Values -contains $false)
    [pscustomobject]@{ success = $success; checks = $checks } | ConvertTo-Json -Depth 4
    if (-not $success) { exit 1 }
    exit 0
}

$script:Mutex = New-Object System.Threading.Mutex($false, $script:MutexName)
try {
    $script:OwnsMutex = $script:Mutex.WaitOne(0, $false)
}
catch [System.Threading.AbandonedMutexException] {
    $script:OwnsMutex = $true
}

if (-not $script:OwnsMutex) {
    $eventName = if ($OpenDashboard) { $script:OpenDashboardEventName } else { $script:ActivationEventName }
    $signalReason = if ($OpenDashboard) { "manual-open" } else { "activation" }
    $signaled = $false
    Write-TrayLog "Secondary tray launcher detected; signaling existing instance. reason=$signalReason event=$eventName"
    for ($attempt = 0; $attempt -lt 5; $attempt++) {
        try {
            $existingEvent = [System.Threading.EventWaitHandle]::OpenExisting($eventName)
            [void]$existingEvent.Set()
            $existingEvent.Dispose()
            $signaled = $true
            break
        }
        catch {
            Start-Sleep -Milliseconds 200
        }
    }
    if (-not $signaled) {
        Write-TrayLog "Could not signal existing tray instance. reason=$signalReason event=$eventName" "ERROR"
    }
    $script:Mutex.Dispose()
    exit 0
}

$script:ActivationEvent = New-Object System.Threading.EventWaitHandle(
    $false,
    [System.Threading.EventResetMode]::AutoReset,
    $script:ActivationEventName
)
$script:OpenDashboardEvent = New-Object System.Threading.EventWaitHandle(
    $false,
    [System.Threading.EventResetMode]::AutoReset,
    $script:OpenDashboardEventName
)

Clear-RecoveryPause
$initialPortState = Select-AtlasStartupPort -Reason "tray-startup" -Persist
Write-TrayLog "Tray starting. launcher_pid=$PID project=$($script:ProjectRoot) url=$($script:BaseUrl) configured_port=$($script:ConfiguredPort) selected_port=$($script:Port) port_state=$($initialPortState.State) port_selection=$($script:PortSelectionReason) icon=$($script:IconPath)"

try {
    $script:BackendJob = New-Object OpenIntelAtlas.KillOnCloseJob
    Write-TrayLog "Backend job object ready. ownership=job-kill-on-close"
    $script:TrayIcon = New-AtlasTrayIcon
    $script:NotifyIcon = New-Object System.Windows.Forms.NotifyIcon
    $script:NotifyIcon.Icon = $script:TrayIcon
    $script:NotifyIcon.Text = "$($script:AppName)：準備中"
    $script:NotifyIcon.Visible = $true

    $script:TaskbarListener = New-Object OpenIntelAtlas.TrayNative
    $script:TaskbarListener.add_TaskbarCreated({ Restore-TrayIcon -Reason "taskbar-created" })

    $script:Menu = New-Object System.Windows.Forms.ContextMenu
    $titleItem = New-Object System.Windows.Forms.MenuItem
    $titleItem.Text = $script:AppName
    $titleItem.Enabled = $false

    $script:StatusItem = New-Object System.Windows.Forms.MenuItem
    $script:StatusItem.Text = "狀態：準備中"
    $script:StatusItem.Enabled = $false

    $openItem = New-Object System.Windows.Forms.MenuItem
    $openItem.Text = "開啟 Atlas"
    $openItem.add_Click({ Open-AtlasDashboard })

    $script:StartItem = New-Object System.Windows.Forms.MenuItem
    $script:StartItem.Text = "啟動後端"
    $script:StartItem.add_Click({ [void](Start-AtlasServer -Reason "tray-menu") })

    $script:RestartItem = New-Object System.Windows.Forms.MenuItem
    $script:RestartItem.Text = "重新啟動後端"
    $script:RestartItem.add_Click({ Restart-AtlasServer })

    $script:StopItem = New-Object System.Windows.Forms.MenuItem
    $script:StopItem.Text = "停止後端"
    $script:StopItem.add_Click({ Stop-AtlasServer -Reason "tray-menu" })

    $refreshItem = New-Object System.Windows.Forms.MenuItem
    $refreshItem.Text = "重新檢查狀態"
    $refreshItem.add_Click({
        $health = Refresh-AtlasStatus
        if ($health.Ok) {
            Show-TrayMessage "Atlas API 正常，版本 $($health.Version)。"
        }
        else {
            Show-TrayMessage "Atlas API 尚未就緒。" ([System.Windows.Forms.ToolTipIcon]::Warning)
        }
    })

    $logItem = New-Object System.Windows.Forms.MenuItem
    $logItem.Text = "開啟 log 資料夾"
    $logItem.add_Click({ Open-AtlasLogFolder })

    $exitItem = New-Object System.Windows.Forms.MenuItem
    $exitItem.Text = "結束托盤並停止後端"
    $exitItem.add_Click({
        if ($script:IsShuttingDown) { return }
        try {
            Set-RecoveryPause
        }
        catch {
            Show-TrayMessage "無法暫停自動恢復；為避免托盤立刻重啟，本次不會結束。" ([System.Windows.Forms.ToolTipIcon]::Error) 6000
            return
        }
        $script:IsShuttingDown = $true
        Write-TrayLog "Exit requested from tray menu."
        $script:NotifyIcon.Visible = $false
        Stop-AtlasServer -Reason "tray-exit"
        [System.Windows.Forms.Application]::Exit()
    })

    foreach ($item in @(
        $titleItem,
        $script:StatusItem,
        (New-Object System.Windows.Forms.MenuItem "-"),
        $openItem,
        (New-Object System.Windows.Forms.MenuItem "-"),
        $script:StartItem,
        $script:RestartItem,
        $script:StopItem,
        $refreshItem,
        (New-Object System.Windows.Forms.MenuItem "-"),
        $logItem,
        (New-Object System.Windows.Forms.MenuItem "-"),
        $exitItem
    )) {
        [void]$script:Menu.MenuItems.Add($item)
    }

    $script:NotifyIcon.ContextMenu = $script:Menu
    $script:NotifyIcon.add_DoubleClick({ Open-AtlasDashboard })

    $script:Timer = New-Object System.Windows.Forms.Timer
    $script:Timer.Interval = 1000
    $script:Timer.add_Tick({
        if ($script:IsShuttingDown) {
            return
        }
        if ($null -ne $script:SmokeDeadlineUtc -and [DateTime]::UtcNow -ge $script:SmokeDeadlineUtc) {
            Write-TrayLog "Smoke-test deadline reached; exiting cleanly."
            $script:IsShuttingDown = $true
            $script:Timer.Stop()
            [System.Windows.Forms.Application]::Exit()
            return
        }

        if ($script:ActivationEvent.WaitOne(0)) {
            Restore-TrayIcon -Reason "secondary-launch"
            Show-TrayMessage "Atlas 托盤已在執行。"
        }

        if ($script:OpenDashboardEvent.WaitOne(0)) {
            Restore-TrayIcon -Reason "manual-open"
            $script:OpenDashboardWhenHealthy = $true
            Write-TrayLog "Manual dashboard-open request received. url=$($script:BaseUrl)"
            [void](Refresh-AtlasStatus)
        }

        Complete-AtlasProcess
        if ($null -ne $script:RestartDueUtc -and [DateTime]::UtcNow -ge $script:RestartDueUtc -and -not $script:IsShuttingDown) {
            $script:RestartDueUtc = $null
            [void](Start-AtlasServer -Reason "automatic-recovery")
        }

        if (([DateTime]::UtcNow - $script:LastHealthProbeUtc).TotalSeconds -ge 5) {
            [void](Refresh-AtlasStatus)
        }
    })

    Set-TrayStatus "準備中"
    if ($script:AutoStart) {
        [void](Start-AtlasServer -Reason "tray-startup")
    }
    else {
        Set-TrayStatus "待命"
        Update-MenuOwnership
    }

    $script:Timer.Start()
    Write-TrayLog "Tray ready. activation_event=$($script:ActivationEventName) taskbar_message=$($script:TaskbarListener.TaskbarCreatedMessage)"
    if ($SmokeTestSeconds -eq 0) {
        Show-TrayMessage "已常駐系統托盤；雙擊 icon 可開啟 Atlas。"
    }
    [System.Windows.Forms.Application]::Run()
}
finally {
    $script:IsShuttingDown = $true
    if ($null -ne $script:Timer) {
        $script:Timer.Stop()
        $script:Timer.Dispose()
    }
    if (Test-OwnedAtlasRunning) {
        Stop-AtlasServer -Reason "tray-shutdown"
    }
    if ($null -ne $script:BackendJob) {
        $script:BackendJob.Dispose()
        $script:BackendJob = $null
    }
    if ($null -ne $script:NotifyIcon) {
        $script:NotifyIcon.Visible = $false
        $script:NotifyIcon.Dispose()
    }
    if ($null -ne $script:Menu) { $script:Menu.Dispose() }
    if ($null -ne $script:TaskbarListener) { $script:TaskbarListener.Dispose() }
    if ($null -ne $script:TrayIcon) { $script:TrayIcon.Dispose() }
    if ($null -ne $script:ActivationEvent) { $script:ActivationEvent.Dispose() }
    if ($null -ne $script:OpenDashboardEvent) { $script:OpenDashboardEvent.Dispose() }
    if ($script:OwnsMutex -and $null -ne $script:Mutex) { $script:Mutex.ReleaseMutex() }
    if ($null -ne $script:Mutex) { $script:Mutex.Dispose() }
    Write-TrayLog "Tray stopped."
}
