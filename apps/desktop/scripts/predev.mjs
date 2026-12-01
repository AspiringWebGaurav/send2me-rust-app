#!/usr/bin/env node

/**
 * Send2Me — Pre-Dev Lifecycle Coordinator & Process Cleanup Supervisor
 *
 * 1. Cleanly terminates lingering Send2Me development processes, Vite, Cargo/rustc, and Tauri CLI workers.
 * 2. Frees Vite frontend dev port (5173).
 * 3. Sweeps stale OTA update flags and staged binaries before launching dev.
 * 4. Launches a breakaway exit-watchdog on Windows (`CREATE_BREAKAWAY_FROM_JOB`) so abrupt
 *    terminal closure or `kill` terminates & detaches all Send2Me dev workers cleanly.
 * 5. Supports `--dev-only` to preserve system-installed Send2Me services.
 */

import { execFileSync, execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const APP_DIR = path.resolve(__dirname, '..');
export const REPO_ROOT = path.resolve(APP_DIR, '../..');

const isWindows = process.platform === 'win32';

export function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const start = Date.now();
    while (Date.now() - start < ms) {}
  }
}

export function getDevSessionFilePath() {
  return path.join(os.tmpdir(), 'send2me-dev-session.json');
}

export function getSessionCleanupLockPath(sessionFile = getDevSessionFilePath(), sessionToken = '') {
  return `${sessionFile}.${sessionToken || 'default'}.lock`;
}

export function readDevSessionState(sessionFile = getDevSessionFilePath()) {
  try {
    if (!fs.existsSync(sessionFile)) return null;
    const raw = fs.readFileSync(sessionFile, 'utf8').trim();
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeDevSessionState(state, sessionFile = getDevSessionFilePath()) {
  try {
    const tmp = `${sessionFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
    fs.renameSync(tmp, sessionFile);
    return true;
  } catch {
    return false;
  }
}

export function updateDevSessionPids(pids = {}, sessionToken, sessionFile = getDevSessionFilePath()) {
  try {
    const cur = readDevSessionState(sessionFile);
    if (!cur || cur.sessionToken !== sessionToken || cur.state === 'done') return false;
    const next = { ...cur };
    if (pids.tauriPid !== undefined) next.tauriPid = Number(pids.tauriPid) || 0;
    if (pids.vitePid !== undefined) next.vitePid = Number(pids.vitePid) || 0;
    return writeDevSessionState(next, sessionFile);
  } catch {
    return false;
  }
}

export function updateDevSessionTauriPid(tauriPid, sessionToken, sessionFile = getDevSessionFilePath()) {
  return updateDevSessionPids({ tauriPid }, sessionToken, sessionFile);
}

export function acquireSessionCleanupLock(sessionFile = getDevSessionFilePath(), sessionToken = '') {
  const lockPath = getSessionCleanupLockPath(sessionFile, sessionToken);
  try {
    const fd = fs.openSync(lockPath, 'wx');
    fs.writeFileSync(fd, String(process.pid), 'utf8');
    fs.closeSync(fd);
    return lockPath;
  } catch {
    return null;
  }
}

export function releaseSessionCleanupLock(lockPath) {
  if (!lockPath) return;
  try {
    if (fs.existsSync(lockPath)) {
      fs.unlinkSync(lockPath);
    }
  } catch {}
}

export function launchDetachedWatchdog(opts = {}) {
  const {
    nodeExe = process.execPath,
    watchdogScript = path.join(__dirname, 'dev-watchdog.mjs'),
    sessionFile = getDevSessionFilePath(),
    sessionToken = '',
    devPid = process.pid,
    rootDevPid = 0,
    repoRoot = REPO_ROOT,
  } = opts;

  const args = [
    watchdogScript,
    `--dev-pid=${devPid}`,
    `--root-pid=${rootDevPid}`,
    `--token=${sessionToken}`,
    `--session=${sessionFile}`,
    `--repo=${repoRoot}`,
  ];

  if (isWindows) {
    try {
      const argLine = args.map((a) => `"${String(a).replace(/"/g, '\\"')}"`).join(' ');
      const psScript = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace Send2MeDev {
  public static class Win32Spawn {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO {
      public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
      public int dwX; public int dwY; public int dwXSize; public int dwYSize;
      public int dwXCountChars; public int dwYCountChars; public int dwFillAttribute;
      public int dwFlags; public short wShowWindow; public short cbReserved2;
      public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_INFORMATION {
      public IntPtr hProcess; public IntPtr hThread; public int dwProcessId; public int dwThreadId;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CreateProcessW(
      string lpApplicationName, string lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes,
      bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory,
      ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);
    public static int Launch(string exe, string argLine, string workDir) {
      STARTUPINFO si = new STARTUPINFO();
      si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
      PROCESS_INFORMATION pi;
      string cmdLine = "\\"" + exe + "\\" " + argLine;
      uint baseFlags = 0x08000000u | 0x00000200u | 0x00000008u; // CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS
      // Strictly require CREATE_BREAKAWAY_FROM_JOB so closing/killing terminal never kills watchdog;
      // if denied by host Job Object, return 0 so caller falls back to WMI Win32_Process.Create!
      bool ok = CreateProcessW(exe, cmdLine, IntPtr.Zero, IntPtr.Zero, false, baseFlags | 0x01000000u, IntPtr.Zero, workDir, ref si, out pi);
      if (!ok) return 0;
      int pid = pi.dwProcessId;
      if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
      if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
      return pid;
    }
  }
}
'@ -ErrorAction SilentlyContinue
$wdPid = [Send2MeDev.Win32Spawn]::Launch('${nodeExe.replace(/'/g, "''")}', '${argLine.replace(/'/g, "''")}', '${repoRoot.replace(/'/g, "''")}')
if ($wdPid -gt 0) { Write-Output "breakaway:$wdPid"; exit 0 }
try {
  $wmiCmd = '"${nodeExe.replace(/'/g, "''")}" ${argLine.replace(/'/g, "''")}'
  $wmiRes = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $wmiCmd; CurrentDirectory = '${repoRoot.replace(/'/g, "''")}' }
  if ($wmiRes -and $wmiRes.ReturnValue -eq 0 -and $wmiRes.ProcessId -gt 0) {
    Write-Output "wmi:$($wmiRes.ProcessId)"
    exit 0
  }
} catch {}
Write-Output 'none:0'
`;
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        windowsHide: true,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 6000,
      }).trim();
      const parts = out.split(':');
      const method = parts[0] || 'none';
      const pid = Number(parts[1] || '0');
      if (pid > 0) {
        return { launched: true, pid, method };
      }
    } catch {}
  }

  try {
    const wd = spawn(nodeExe, args, {
      cwd: repoRoot,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });
    wd.unref();
    return { launched: true, pid: wd.pid || 0, method: 'node-detached' };
  } catch {
    return { launched: false, pid: 0, method: 'none' };
  }
}

export function listSend2MeProcesses(rootDir = REPO_ROOT) {
  if (!isWindows) {
    return { all: [], devProcs: [], installedProcs: [] };
  }

  const normalizedRoot = path.resolve(rootDir).replace(/\//g, '\\').toLowerCase();
  let parsed = [];

  try {
    const psCmd =
      "$p = Get-CimInstance Win32_Process -Filter \"Name='send2me.exe'\" -ErrorAction SilentlyContinue | ForEach-Object { [PSCustomObject]@{ pid = $_.ProcessId; path = $_.ExecutablePath } }; if ($p) { $p | ConvertTo-Json -Compress }";
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psCmd],
      {
        windowsHide: true,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 4000,
      }
    ).trim();
    if (out) {
      const json = JSON.parse(out);
      parsed = Array.isArray(json) ? json : [json];
    }
  } catch {
    parsed = [];
  }

  const devProcs = [];
  const installedProcs = [];

  for (const proc of parsed) {
    if (!proc || !proc.pid) continue;
    const exePath = String(proc.path || '');
    const normExe = exePath.replace(/\//g, '\\').toLowerCase();
    if (!normExe || normExe.startsWith(normalizedRoot + '\\') || normExe === normalizedRoot || normExe.includes('target\\debug')) {
      devProcs.push(proc);
    } else {
      installedProcs.push(proc);
    }
  }

  return { all: parsed, devProcs, installedProcs };
}

export function killRepoDevSupportProcesses(opts = {}) {
  const {
    repoRoot = REPO_ROOT,
    includeWatchdogs = true,
    excludePids = new Set(),
    tauriPid = 0,
    vitePid = 0,
  } = opts;

  for (const knownPid of [tauriPid, vitePid]) {
    if (knownPid && knownPid !== process.pid && !excludePids.has(knownPid)) {
      try {
        if (isWindows) {
          execSync(`taskkill /F /T /PID ${knownPid} 2>nul || exit 0`, {
            windowsHide: true,
            shell: true,
            stdio: 'ignore',
          });
        } else {
          process.kill(knownPid, 'SIGKILL');
        }
      } catch {}
    }
  }

  if (!isWindows) {
    return;
  }

  const normalizedRoot = path.resolve(repoRoot).replace(/\//g, '\\').toLowerCase();
  const safeSet = new Set([process.pid, ...excludePids]);

  try {
    const psCmd =
      "Get-CimInstance Win32_Process -Filter \"Name='node.exe' OR Name='vite.exe' OR Name='cargo.exe' OR Name='rustc.exe' OR Name='esbuild.exe' OR Name='tauri.exe'\" -ErrorAction SilentlyContinue | ForEach-Object { [PSCustomObject]@{ pid = $_.ProcessId; name = $_.Name; cmd = $_.CommandLine } } | ConvertTo-Json -Compress";
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 4500,
    }).trim();
    if (!out) return;
    const raw = JSON.parse(out);
    const list = Array.isArray(raw) ? raw : [raw];

    for (const proc of list) {
      if (!proc || !proc.pid || safeSet.has(proc.pid)) continue;
      const cmd = String(proc.cmd || '');
      const normCmd = cmd.replace(/\//g, '\\').toLowerCase();
      if (!normCmd) continue;

      const inRepo = normCmd.includes(normalizedRoot);
      const isSend2MeWatchdog = includeWatchdogs && normCmd.includes('dev-watchdog.mjs') && inRepo;
      const isSend2MeCargoWorker =
        (proc.name === 'cargo.exe' || proc.name === 'rustc.exe') &&
        (inRepo ||
          normCmd.includes('send2me') ||
          normCmd.includes('p2p_drive') ||
          normCmd.includes('target\\debug'));
      const isSend2MeDevWorker =
        inRepo &&
        (normCmd.includes('@tauri-apps\\cli\\tauri.js') ||
          normCmd.includes('node_modules\\vite') ||
          normCmd.includes('esbuild') ||
          normCmd.includes('apps\\desktop\\src-tauri') ||
          normCmd.includes('apps\\desktop\\scripts\\dev.mjs') ||
          normCmd.includes('scripts\\dev.mjs'));

      if (isSend2MeWatchdog || isSend2MeCargoWorker || isSend2MeDevWorker) {
        try {
          execSync(`taskkill /F /T /PID ${proc.pid} 2>nul || exit 0`, {
            windowsHide: true,
            shell: true,
            stdio: 'ignore',
          });
        } catch {}
      }
    }
  } catch {}
}

export function freePortsSync(ports = [5173], excludePids = new Set()) {
  if (!isWindows) return;
  try {
    const netstatOut = execSync('netstat -ano', {
      windowsHide: true,
      shell: true,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
    });

    const pids = new Set();
    const patterns = ports.map((p) => `:${p}`);

    for (const line of netstatOut.split('\n')) {
      if ((line.includes('LISTENING') || line.includes('ESTABLISHED')) && patterns.some((p) => line.includes(p))) {
        const parts = line.trim().split(/\s+/);
        const pid = parts[parts.length - 1];
        if (pid && pid !== '0' && pid !== String(process.pid) && !excludePids.has(Number(pid))) {
          pids.add(pid);
        }
      }
    }

    for (const pid of pids) {
      try {
        execSync(`taskkill /F /PID ${pid} 2>nul || exit 0`, {
          windowsHide: true,
          shell: true,
          stdio: 'ignore',
        });
      } catch {}
    }
  } catch {}
}

export function freePort(port = 5173) {
  freePortsSync([port]);
}

export function cleanStaleUpdateFlags(opts = {}) {
  const preserveDevVersion = Boolean(opts.preserveDevVersion);
  try {
    const tempDir =
      process.env.TEMP ||
      (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Local', 'Temp') : '');
    const localAppData =
      process.env.LOCALAPPDATA ||
      (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Local') : '');
    const appData =
      process.env.APPDATA ||
      (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Roaming') : '');

    const suffix = process.env.SEND2ME_APP_DIR_SUFFIX || '';
    const candidates = [
      tempDir ? path.join(tempDir, 'com.send2me.app', 'update_restart.flag') : '',
      tempDir ? path.join(tempDir, 'com.send2me.app', 'dev_staged.flag') : '',
      localAppData ? path.join(localAppData, `Send2Me${suffix}`, 'update_restart.flag') : '',
    ];

    if (!preserveDevVersion) {
      candidates.push(
        appData ? path.join(appData, `send2me${suffix}`, 'version_override.txt') : '',
        appData ? path.join(appData, `send2me${suffix}`, 'post_update_show.flag') : '',
        localAppData ? path.join(localAppData, `Send2Me${suffix}`, 'installed_version.txt') : '',
        localAppData ? path.join(localAppData, `Send2Me${suffix}`, 'post_update_show.flag') : ''
      );
    }

    // Sweep stale dev-session lock files from previous force-killed terminals
    try {
      const tmpRoot = os.tmpdir();
      for (const entry of fs.readdirSync(tmpRoot)) {
        if (entry.startsWith('send2me-dev-session.json.') && entry.endsWith('.lock')) {
          const lockFile = path.join(tmpRoot, entry);
          const stat = fs.statSync(lockFile);
          if (Date.now() - stat.mtimeMs > 60 * 60 * 1000) {
            fs.unlinkSync(lockFile);
          }
        }
      }
    } catch {}

    for (const flagPath of candidates.filter(Boolean)) {
      if (fs.existsSync(flagPath)) {
        try {
          fs.unlinkSync(flagPath);
        } catch {}
      }
    }

    const targetDirs = [
      path.join(REPO_ROOT, 'target', 'debug'),
      path.join(APP_DIR, 'src-tauri', 'target', 'debug'),
    ];
    for (const debugTargetDir of targetDirs) {
      if (!fs.existsSync(debugTargetDir)) continue;
      try {
        const files = fs.readdirSync(debugTargetDir);
        for (const f of files) {
          if (
            f.endsWith('.bad') ||
            f.endsWith('.staged') ||
            f.endsWith('.tmp') ||
            f.endsWith('.part') ||
            f.endsWith('.old')
          ) {
            try {
              fs.unlinkSync(path.join(debugTargetDir, f));
            } catch {}
          }
        }
      } catch {}
    }
  } catch {}
}

export function killDevProcesses(opts = {}) {
  if (!isWindows) {
    try {
      execSync('pkill -9 -f send2me 2>/dev/null || true', { stdio: 'ignore' });
    } catch {}
    return { devProcs: [], installedProcs: [] };
  }

  const { devProcs, installedProcs } = listSend2MeProcesses(REPO_ROOT);
  const includeInstalled = Boolean(opts.all || opts.includeInstalled);

  const targets = includeInstalled ? [...devProcs, ...installedProcs] : devProcs;

  for (const proc of targets) {
    if (proc.pid && proc.pid !== process.pid) {
      try {
        execSync(`taskkill /F /T /PID ${proc.pid} 2>nul || exit 0`, {
          windowsHide: true,
          shell: true,
          stdio: 'ignore',
        });
      } catch {}
    }
  }

  if (!opts.devOnly && targets.length === 0) {
    try {
      execSync('taskkill /F /IM send2me.exe /T 2>nul || exit 0', { windowsHide: true, shell: true, stdio: 'ignore' });
      execSync('taskkill /F /IM Send2Me.exe /T 2>nul || exit 0', { windowsHide: true, shell: true, stdio: 'ignore' });
    } catch {}
  }

  if (opts.includeSupport !== false) {
    killRepoDevSupportProcesses(opts);
  }

  return { devProcs, installedProcs };
}

export function cleanLingeringProcesses(opts = {}) {
  const procs = killDevProcesses(opts);
  const excludePids = new Set(opts.excludePids || []);
  if (opts.devOnly) {
    for (const p of procs.installedProcs) {
      if (p?.pid) excludePids.add(p.pid);
    }
  }

  freePortsSync([5173], excludePids);
  cleanStaleUpdateFlags(opts);
  sleepSync(150);

  return procs;
}

export async function main() {
  const args = new Set(process.argv.slice(2));
  const all = args.has('--all') || args.has('--include-installed');
  const devOnly = args.has('--dev-only') || !all;

  cleanLingeringProcesses({ devOnly, all, includeSupport: true, includeWatchdogs: true });

  if (devOnly) {
    console.log(
      '🧹 Pre-dev (--dev-only): Cleaned dev Send2Me processes, detached workers, and freed port 5173 (installed service preserved).'
    );
  } else if (all) {
    console.log(
      '🧹 Pre-dev (--all): Cleaned all Send2Me processes (dev & installed), detached workers, freed port 5173, and purged staged update flags.'
    );
  } else {
    console.log(
      '🧹 Pre-dev: Cleaned dev Send2Me processes, detached workers, freed port 5173, and purged staged update flags.'
    );
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

if (isMain) {
  main().catch((err) => {
    console.error('❌ Pre-dev supervisor error:', err);
    process.exit(1);
  });
}
