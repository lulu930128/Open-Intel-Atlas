"""Keep the scheduled task alive with its tray, without opening a console."""

import os
from pathlib import Path
import subprocess
import sys


def main(args):
    here = Path(__file__).resolve().parent
    powershell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    command = [str(powershell), "-NoLogo", "-NoProfile", "-NonInteractive", "-STA",
               "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File"]
    if args == ["tray"]:
        command.append(str(here / "atlas-tray.ps1"))
    elif len(args) == 2 and args[0] == "recovery" and args[1].strip():
        data = here.parent / "data"
        command.extend([str(here / "atlas-tray-recovery.ps1"), "-TaskName", args[1],
                        "-PausePath", str(data / "runtime/atlas-tray.paused"),
                        "-LogPath", str(data / "logs/atlas-tray-recovery.log")])
    else:
        return 2

    # A scheduled console application can activate Windows Terminal before
    # PowerShell processes -WindowStyle. Avoid allocating a console at all.
    # Wait and propagate the result so Task Scheduler still sees Running.
    return subprocess.call(command, cwd=here, stdin=subprocess.DEVNULL,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           creationflags=subprocess.CREATE_NO_WINDOW)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
