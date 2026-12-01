#!/usr/bin/env node

/**
 * Send2Me — Unified Development Runner & Exit-Guard Supervisor
 *
 * 1. Runs pre-dev cleanup (terminates lingering dev workers & frees port 5173).
 * 2. Launches a breakaway / WMI-detached exit watchdog so closing or force-killing
 *    the terminal immediately terminates & detaches all Send2Me processes and ports.
 * 3. Runs Vite directly via `process.execPath` (`shell: false`) and launches Tauri dev
 *    with `beforeDevCommand: ""` via `--config`, eliminating Windows `cmd.exe`
 *    "Terminate batch job (Y/N)?" prompts on Ctrl+C completely.
 * 4. Traps SIGINT, SIGTERM, SIGHUP, SIGBREAK, and exit once for clean teardown.
 * 5. Supports seamless OTA dev restarts when `update_restart.flag` is written.
 */

import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  REPO_ROOT,
  acquireSessionCleanupLock,
  cleanLingeringProcesses,
  cleanStaleUpdateFlags,
  freePortsSync,
  getDevSessionFilePath,
  killDevProcesses,
  launchDetachedWatchdog,
  readDevSessionState,
  releaseSessionCleanupLock,
  updateDevSessionPids,
  writeDevSessionState,
} from './predev.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appDir = path.resolve(__dirname, '..');
const isWindows = process.platform === 'win32';
const rootDevPid = Number(process.env.SEND2ME_ROOT_DEV_PID || '0') || 0;
const sessionFile = getDevSessionFilePath();
const sessionToken = `${Date.now()}_${process.pid}`;

process.env.NODE_NO_WARNINGS = '1';

// Write lightweight Tauri dev override config so `tauri dev` doesn't spawn `cmd.exe /c npm run dev:frontend`
const devConfigOverridePath = path.join(os.tmpdir(), 'send2me-tauri-dev-config.json');
try {
  fs.writeFileSync(
    devConfigOverridePath,
    JSON.stringify({ build: { beforeDevCommand: '' } }),
    'utf8'
  );
} catch {}

console.log('\n===============================================================');
console.log('  ⚡ Send2Me — Local Dev Environment (Direct P2P Mode)');
console.log('===============================================================');
console.log(`  📁 App Directory : ${appDir}`);
console.log(`  🦀 Rust Core     : ${path.join(appDir, 'src-tauri')}`);
console.log('  🖥️ Dev Server    : http://localhost:5173 (Vite + React 19)');
console.log('  🛡️ Exit Guard    : Breakaway Terminal Watchdog Active');
console.log('  🛑 To Stop       : Press Ctrl+C once or close terminal cleanly');
console.log('===============================================================\n');

const initExclude = new Set([process.pid, ...(rootDevPid > 0 ? [rootDevPid] : [])]);
cleanLingeringProcesses({
  devOnly: true,
  includeSupport: true,
  includeWatchdogs: true,
  excludePids: initExclude,
});

writeDevSessionState(
  {
    sessionToken,
    devPid: process.pid,
    rootDevPid,
    tauriPid: 0,
    vitePid: 0,
    state: 'running',
    startedAt: Date.now(),
  },
  sessionFile
);

const watchdogScript = path.join(__dirname, 'dev-watchdog.mjs');
const watchdogInfo = launchDetachedWatchdog({
  nodeExe: process.execPath,
  watchdogScript,
  sessionFile,
  sessionToken,
  devPid: process.pid,
  rootDevPid,
  repoRoot: REPO_ROOT,
});

let viteChild = null;
let tauriChild = null;
let isUserExiting = false;
let hasCleanedUp = false;

function killTreeSync(pid) {
  if (!pid || pid === process.pid) return;
  try {
    if (isWindows) {
      execSync(`taskkill /F /T /PID ${pid} 2>nul || exit 0`, {
        windowsHide: true,
        shell: true,
        stdio: 'ignore',
      });
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {}
}

function cleanExit(signal = 'EXIT') {
  if (hasCleanedUp) return;
  hasCleanedUp = true;
  isUserExiting = true;

  console.log(`\n🛑 Received ${signal}: Detaching and stopping Send2Me dev environment...`);

  const lockPath = acquireSessionCleanupLock(sessionFile, sessionToken);
  try {
    const curState = readDevSessionState(sessionFile);
    if (curState && curState.sessionToken === sessionToken) {
      writeDevSessionState({ ...curState, state: 'done', closedBy: signal }, sessionFile);
    }

    killTreeSync(tauriChild?.pid || 0);
    killTreeSync(viteChild?.pid || 0);

    const safePids = new Set([
      process.pid,
      ...(rootDevPid > 0 ? [rootDevPid] : []),
      ...(watchdogInfo?.pid ? [watchdogInfo.pid] : []),
    ]);

    killDevProcesses({
      devOnly: true,
      tauriPid: tauriChild?.pid || 0,
      vitePid: viteChild?.pid || 0,
      includeSupport: true,
      includeWatchdogs: false,
      excludePids: safePids,
    });
    freePortsSync([5173], safePids);
    cleanStaleUpdateFlags({ preserveDevVersion: false });
  } finally {
    releaseSessionCleanupLock(lockPath);
  }

  console.log('🧹 Cleaned up dev Send2Me process, Vite dev server, and worker threads.');
  console.log('✨ System and ports returned back to normal.\n');
  process.exit(0);
}

process.on('SIGINT', () => cleanExit('SIGINT'));
process.on('SIGTERM', () => cleanExit('SIGTERM'));
process.on('SIGHUP', () => cleanExit('SIGHUP'));
process.on('SIGBREAK', () => cleanExit('SIGBREAK'));
process.on('uncaughtException', (err) => {
  console.error('Dev supervisor error:', err);
  cleanExit('EXCEPTION');
});
process.on('exit', () => cleanExit('EXIT'));

function consumeUpdateRestartFlag() {
  const tempDir =
    process.env.TEMP ||
    (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Local', 'Temp') : '');
  const localAppData =
    process.env.LOCALAPPDATA ||
    (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Local') : '');

  const flags = [
    tempDir ? path.join(tempDir, 'com.send2me.app', 'update_restart.flag') : '',
    localAppData ? path.join(localAppData, 'Send2Me', 'update_restart.flag') : '',
  ].filter(Boolean);

  let foundVersion = null;
  for (const flagPath of flags) {
    if (fs.existsSync(flagPath)) {
      try {
        foundVersion = fs.readFileSync(flagPath, 'utf8').trim() || foundVersion || 'latest';
        fs.unlinkSync(flagPath);
      } catch {}
    }
  }
  return foundVersion;
}

function probePortHost(port, host) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(400);
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    sock.once('timeout', () => done(false));
    try {
      sock.connect(port, host);
    } catch {
      done(false);
    }
  });
}

async function waitForPortReady(port = 5173, timeoutMs = 15000) {
  const start = Date.now();
  while (!isUserExiting) {
    const results = await Promise.all([
      probePortHost(port, '127.0.0.1'),
      probePortHost(port, '::1'),
    ]);
    if (results.some(Boolean) || Date.now() - start >= timeoutMs) {
      return;
    }
    await new Promise((r) => setTimeout(r, 120));
  }
}

function startViteDirect() {
  if (viteChild && viteChild.exitCode === null && !viteChild.killed) {
    return Promise.resolve();
  }
  const viteBin = path.resolve(appDir, 'node_modules', 'vite', 'bin', 'vite.js');
  viteChild = spawn(process.execPath, [viteBin, '--port', '5173', '--strictPort'], {
    cwd: appDir,
    stdio: 'inherit',
    shell: false,
    windowsHide: true,
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
  });
  if (viteChild?.pid) {
    updateDevSessionPids({ vitePid: viteChild.pid }, sessionToken, sessionFile);
  }
  viteChild.on('close', (code) => {
    if (!isUserExiting) {
      cleanExit(`VITE_CLOSE_${code || 0}`);
    }
  });
  return waitForPortReady(5173);
}

async function startDevProcess() {
  if (isUserExiting) return;
  await startViteDirect().catch(() => {});
  if (isUserExiting) return;

  const tauriCliScript = path.resolve(appDir, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
  const cliArgs = fs.existsSync(devConfigOverridePath)
    ? ['dev', '--config', devConfigOverridePath]
    : ['dev'];

  tauriChild = spawn(process.execPath, [tauriCliScript, ...cliArgs], {
    cwd: appDir,
    stdio: 'inherit',
    shell: false,
    windowsHide: false,
    env: {
      ...process.env,
      RUST_BACKTRACE: '0',
      NODE_NO_WARNINGS: '1',
    },
  });

  if (tauriChild?.pid) {
    updateDevSessionPids({ tauriPid: tauriChild.pid }, sessionToken, sessionFile);
  }

  tauriChild.on('close', (code) => {
    const restartedVer = consumeUpdateRestartFlag();
    if (!isUserExiting && restartedVer) {
      console.log(`\n[Send2Me Dev] Update v${restartedVer} applied — restarting dev supervisor...\n`);
      try {
        const restartSafe = new Set([
          process.pid,
          ...(rootDevPid > 0 ? [rootDevPid] : []),
          ...(viteChild?.pid ? [viteChild.pid] : []),
          ...(watchdogInfo?.pid ? [watchdogInfo.pid] : []),
        ]);
        cleanLingeringProcesses({
          devOnly: true,
          preserveDevVersion: true,
          includeSupport: false,
          includeWatchdogs: false,
          excludePids: restartSafe,
        });
      } catch {}
      setTimeout(() => {
        void startDevProcess();
      }, 600);
      return;
    }

    if (!isUserExiting) {
      cleanExit(`CLOSE_${code || 0}`);
    }
  });

  tauriChild.on('error', (err) => {
    console.error('Failed to start Tauri dev process:', err);
    cleanExit('ERROR');
  });
}

void startDevProcess();
