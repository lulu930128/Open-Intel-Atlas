import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { verificationRoot } from "../scripts/lib/verification-output.mjs";
import { dirname, join } from "node:path";
import { test } from "node:test";

// Exercise the wrapper with two harmless scripts. Do not register tasks,
// start another tray, touch production data or depend on a visible desktop.
test("Windows 登入及復原入口不配置主控台，傳回既有工作退出碼", { skip: process.platform !== "win32" }, t => {
  const { SystemRoot, Path, ProgramData } = process.env;
  const system = join(SystemRoot, "System32");
  const root = mkdtempSync(join(verificationRoot(), "atlas scheduled "));
  const env = {
    SystemRoot, WINDIR: SystemRoot, SystemDrive: SystemRoot.slice(0, 2),
    ProgramData: ProgramData && !ProgramData.includes("%") ? ProgramData : join(dirname(SystemRoot), "ProgramData"),
    Path, TEMP: root, TMP: root, TMPDIR: root, PROJECT_TEST_TEMP: root
  };
  const opts = { cwd: root, env, windowsHide: true, timeout: 15000, encoding: "utf8" };
  const found = spawnSync(join(system, "where.exe"), ["$PATH:pythonw.exe"], opts);
  assert.ifError(found.error);
  const pythonw = found.stdout.split(/\r?\n/).find(p => p && !/\\WindowsApps\\/i.test(p));
  if (!pythonw) return t.skip("未安裝選用的 pythonw.exe");
  const entry = join(root, "atlas-scheduled.pyw");
  copyFileSync(new URL("../scripts/atlas-scheduled.pyw", import.meta.url), entry);
  const stub = String.raw`param([string]$TaskName,[string]$PausePath,[string]$LogPath)
$ErrorActionPreference = "Stop"
Add-Type -Namespace Atlas -Name ConsoleCheck -MemberDefinition '[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern System.IntPtr GetConsoleWindow();'
if ([Atlas.ConsoleCheck]::GetConsoleWindow() -ne [IntPtr]::Zero) { exit 19 }
if ((Get-Location).Path -ne $PSScriptRoot) { exit 20 }
if ($PSCommandPath.EndsWith("recovery.ps1")) {
    $base = Split-Path -Parent $PSScriptRoot
    if ($TaskName -ne "Test Atlas" -or $PausePath -ne (Join-Path $base 'data\runtime\atlas-tray.paused') -or $LogPath -ne (Join-Path $base 'data\logs\atlas-tray-recovery.log')) { exit 21 }
    exit 17
}
if ($TaskName) { exit 22 }
exit 16`;
  for (const name of ["atlas-tray.ps1", "atlas-tray-recovery.ps1"]) writeFileSync(join(root, name), stub);
  for (const [args, code] of [[["tray"], 16], [["recovery", "Test Atlas"], 17], [["recovery"], 2], [["unknown"], 2]]) {
    const run = spawnSync(pythonw, ["-I", "-B", "-S", entry, ...args], opts);
    assert.ifError(run.error);
    assert.equal(run.status, code, args.join(" "));
  }
});
