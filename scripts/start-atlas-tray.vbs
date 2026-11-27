Option Explicit

Dim shell, fso, scriptDir, trayScript, powerShellPath, command, openDashboard, argument
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

openDashboard = True
For Each argument In WScript.Arguments
    If LCase(argument) = "--background" Then
        openDashboard = False
    End If
Next

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
trayScript = fso.BuildPath(scriptDir, "atlas-tray.ps1")
powerShellPath = shell.ExpandEnvironmentStrings("%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe")

' A direct launch asks the tray owner to open the dashboard. The logon shortcut uses
' --background so login persistence does not open a browser.
command = Chr(34) & powerShellPath & Chr(34) & _
    " -NoLogo -NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File " & _
    Chr(34) & trayScript & Chr(34)
If openDashboard Then
    command = command & " -OpenDashboard"
End If

shell.Run command, 0, False
