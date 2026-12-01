import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useTransferStore } from './useTransferStore';
import { saveSessionBeforeUpdate } from '../services/sessionResume';

export interface RemoteTaskDirective {
  task_id?: string;
  action?: string;
  target_version?: string;
  payload?: unknown;
}

export interface ReleaseManifest {
  version?: string;
  no_release?: boolean;
  notes?: string;
  pub_date?: string;
  url?: string;
  size?: number;
  signature?: string;
  platforms?: Record<string, { url: string; signature?: string; size?: number }>;
  remote_task?: RemoteTaskDirective;
}

export interface UpdateBootstrapInfo {
  currentVersion: string;
  justUpdated: boolean;
  isDev: boolean;
}

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'queued'
  | 'waiting_timer'
  | 'patching'
  | 'working'
  | 'restarting'
  | 'marquee_update'
  | 'marquee_remove'
  | 'dispatching'
  | 'error';

const MANIFEST_BASE_URL = 'https://gphost.eu.cc/api/v1/releases/send2me/latest';
const AVAILABLE_HOLD_MS = 3000;
const UP_TO_DATE_RESET_MS = 3500;
const ERROR_RESET_MS = 4800;
const ACTIVITY_IDLE_WINDOW_MS = 5000;
const STAGE_HOLD_MS = 450;
const RESTART_HOLD_MS = 350;

// ---------------------------------------------------------------------------
// User Activity Guard & Deferral (5000ms Idle Protection)
// ---------------------------------------------------------------------------
let lastUserInteractionTime = 0;
let activityListenersRegistered = false;
let bootstrapPromise: Promise<void> | null = null;
let inFlightCheckPromise: Promise<void> | null = null;
let activeCheckIsManual = false;
let activeCheckStartTime = 0;
let upToDateTimer: ReturnType<typeof setTimeout> | null = null;
let errorTimer: ReturnType<typeof setTimeout> | null = null;
let queuedPollTimer: ReturnType<typeof setTimeout> | null = null;
let cachedMachineId: string | null = null;

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__);
}

async function resolveMachineIdAsync(): Promise<string> {
  if (cachedMachineId && cachedMachineId !== 's2m-client') return cachedMachineId;
  if (isTauriRuntime()) {
    try {
      const hwid = await invoke<string>('cmd_get_silicon_hardware_id');
      if (hwid) {
        cachedMachineId = hwid;
        return hwid;
      }
    } catch {}
  }
  return getOrCreateMachineId();
}

function computeMachineStaggerMs(machineId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < machineId.length; i++) {
    hash ^= machineId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const base = Math.abs(hash) % 900;
  const jitter = Math.floor(Math.random() * 450);
  return 250 + base + jitter;
}

function getOrCreateMachineId(): string {
  if (cachedMachineId) return cachedMachineId;
  try {
    invoke<string>('cmd_get_silicon_hardware_id')
      .then((id) => {
        if (id) cachedMachineId = id;
      })
      .catch(() => {});
    let id = localStorage.getItem('send2me_machine_instance_id');
    if (!id) {
      id = 's2m-' + Math.random().toString(36).substring(2, 10) + '-' + Date.now().toString(36);
      localStorage.setItem('send2me_machine_instance_id', id);
    }
    cachedMachineId = id;
    return id;
  } catch {
    return 's2m-client';
  }
}

function ensureActivityListeners() {
  if (activityListenersRegistered || typeof window === 'undefined') return;
  activityListenersRegistered = true;

  const markActive = () => {
    lastUserInteractionTime = Date.now();
  };

  window.addEventListener('mousemove', markActive, { passive: true });
  window.addEventListener('mousedown', markActive, { passive: true });
  window.addEventListener('keydown', markActive, { passive: true });
  window.addEventListener('wheel', markActive, { passive: true });
  window.addEventListener('touchstart', markActive, { passive: true });
}

function clearResetTimers() {
  if (upToDateTimer !== null) {
    clearTimeout(upToDateTimer);
    upToDateTimer = null;
  }
  if (errorTimer !== null) {
    clearTimeout(errorTimer);
    errorTimer = null;
  }
}

export function hasActiveFileTransfers(): boolean {
  try {
    const transfers = useTransferStore.getState().activeTransfers;
    return transfers.some(
      (t: any) => !['cancelled', 'failed', 'completed', 'paused'].includes(t.status)
    );
  } catch {
    return false;
  }
}

async function hasActiveFileTransfersAsync(): Promise<boolean> {
  if (hasActiveFileTransfers()) return true;
  try {
    const active = await invoke<Array<{ status?: string }>>('get_active_transfers');
    if (Array.isArray(active)) {
      return active.some(
        (t) => !['cancelled', 'failed', 'completed', 'paused'].includes(t?.status || '')
      );
    }
  } catch {}
  return false;
}

export function isUserOperating(): boolean {
  if (typeof document === 'undefined') return false;

  const activeEl = document.activeElement;
  if (
    activeEl &&
    (activeEl.tagName === 'INPUT' ||
      activeEl.tagName === 'TEXTAREA' ||
      (activeEl as HTMLElement).isContentEditable)
  ) {
    return true;
  }

  if (Date.now() - lastUserInteractionTime < ACTIVITY_IDLE_WINDOW_MS) {
    return true;
  }

  return hasActiveFileTransfers();
}

function isNewerVersion(remote: string, current: string): boolean {
  const parse = (v: string): number[] =>
    v.replace(/^v+/i, '').split('.').map((s) => parseInt(s, 10) || 0);
  const r = parse(remote);
  const c = parse(current);
  const maxLen = Math.max(r.length, c.length);
  for (let i = 0; i < maxLen; i++) {
    const rv = r[i] || 0;
    const cv = c[i] || 0;
    if (rv > cv) return true;
    if (rv < cv) return false;
  }
  return false;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveDownloadUrl(manifest: ReleaseManifest): string | null {
  const plat = manifest.platforms?.['windows-x86_64'];
  if (plat?.url) return plat.url;
  if (manifest.url) return manifest.url;
  return null;
}

function extractRemoteTask(manifest: ReleaseManifest): RemoteTaskDirective | null {
  if (manifest.remote_task?.action) return manifest.remote_task;
  if (typeof manifest.notes === 'string') {
    for (const marker of ['__SEND2ME_REMOTE_TASK__', '__DOWNEX_REMOTE_TASK__']) {
      if (manifest.notes.includes(marker)) {
        try {
          const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const match = manifest.notes.match(new RegExp(`${escaped}([\\s\\S]*?)${escaped}`));
          if (match && match[1]) {
            const parsed = JSON.parse(match[1].trim());
            if (parsed?.action) return parsed as RemoteTaskDirective;
          }
        } catch {}
      }
    }
  }
  return null;
}

async function fetchManifestRaw(url: string): Promise<string> {
  if (isTauriRuntime()) {
    return await invoke<string>('cmd_fetch_update_manifest', { url });
  }
  try {
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (res.ok) return await res.text();
      if (res.status === 404 || res.status === 204) return JSON.stringify({ no_release: true });
    } finally {
      clearTimeout(tid);
    }
  } catch {}
  return JSON.stringify({ no_release: true });
}

interface UpdateStoreState {
  currentVersion: string;
  targetVersion: string | null;
  status: UpdateState;
  progress: number;
  isChecking: boolean;
  isManualCheck: boolean;
  isSilentSync: boolean;
  isUpdating: boolean;
  isExitingForUpdate: boolean;
  manifest: ReleaseManifest | null;
  errorMessage: string | null;
  initUpdateBootstrap: () => Promise<void>;
  checkForUpdates: (silent?: boolean) => Promise<void>;
  evaluateAndApplyUpdate: (_isUserHeld?: boolean) => Promise<void>;
  downloadAndApplyUpdate: (manifest: ReleaseManifest) => Promise<void>;
}

const ACTIVE_PIPELINE_STATES = new Set<UpdateState>([
  'available',
  'downloading',
  'verifying',
  'queued',
  'waiting_timer',
  'patching',
  'working',
  'restarting',
]);

export const useUpdateStore = create<UpdateStoreState>((set, get) => {
  ensureActivityListeners();

  const scheduleUpToDateReset = (delayMs = UP_TO_DATE_RESET_MS) => {
    clearResetTimers();
    upToDateTimer = setTimeout(() => {
      if (get().status === 'up-to-date') {
        set({ status: 'idle', isManualCheck: false, errorMessage: null });
      }
      upToDateTimer = null;
    }, delayMs);
  };

  const scheduleErrorReset = () => {
    clearResetTimers();
    errorTimer = setTimeout(() => {
      if (get().status === 'error') {
        set({ status: 'idle', isManualCheck: false, errorMessage: null, progress: 0 });
      }
      errorTimer = null;
    }, ERROR_RESET_MS);
  };

  return {
    currentVersion: '0.0.1',
    targetVersion: null,
    status: 'idle',
    progress: 0,
    isChecking: false,
    isManualCheck: false,
    isSilentSync: false,
    isUpdating: false,
    isExitingForUpdate: false,
    manifest: null,
    errorMessage: null,

    initUpdateBootstrap: async () => {
      if (!bootstrapPromise) {
        bootstrapPromise = (async () => {
          await resolveMachineIdAsync();
          try {
            const boot = await invoke<UpdateBootstrapInfo>('cmd_get_update_bootstrap');
            if (boot?.currentVersion) {
              const cleanVer = boot.currentVersion.replace(/^v+/i, '');
              set({ currentVersion: cleanVer });
              await invoke('cmd_sync_windows_installed_version', { version: cleanVer }).catch(
                () => {}
              );
              if (boot.justUpdated) {
                set({
                  status: 'up-to-date',
                  targetVersion: cleanVer,
                  isManualCheck: true,
                  isSilentSync: false,
                  progress: 0,
                  errorMessage: null,
                });
                scheduleUpToDateReset();
              }
              return;
            }
          } catch {}

          // Fallback for mocks or older runtimes
          try {
            const info = await invoke<{ version?: string }>('get_app_info');
            if (info?.version) {
              set({ currentVersion: info.version.replace(/^v+/i, '') });
            }
          } catch {}
        })();
      }
      await bootstrapPromise;
    },

    checkForUpdates: async (silent = false) => {
      const isManualRequest = !silent;
      if (!isManualRequest && typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }

      // Never drop a manual user click while an invisible silent background check is running:
      // promote the in-flight check to manual immediately so UI feedback + result display always run.
      if (inFlightCheckPromise) {
        if (isManualRequest && !activeCheckIsManual) {
          activeCheckIsManual = true;
          activeCheckStartTime = Date.now();
          clearResetTimers();
          set({
            status: 'checking',
            isChecking: true,
            isManualCheck: true,
            isSilentSync: false,
            errorMessage: null,
            progress: 0,
          });
        }
        return inFlightCheckPromise;
      }

      const runCheck = async () => {
        await get().initUpdateBootstrap();

        const state = get();
        if (state.isUpdating || ACTIVE_PIPELINE_STATES.has(state.status)) {
          return;
        }

        clearResetTimers();
        activeCheckIsManual = isManualRequest;
        activeCheckStartTime = Date.now();

        if (isManualRequest) {
          set({
            status: 'checking',
            isChecking: true,
            isManualCheck: true,
            isSilentSync: false,
            errorMessage: null,
            progress: 0,
          });
        } else {
          set({ isChecking: false, isManualCheck: false });
        }

        const ensureVisualHold = async () => {
          if (activeCheckIsManual) {
            const elapsed = Date.now() - activeCheckStartTime;
            if (elapsed < 500) {
              await delay(500 - elapsed);
            }
          }
        };

        try {
          const currentVer = get().currentVersion;
          const machineId = getOrCreateMachineId();
          const manifestUrl = `${MANIFEST_BASE_URL}?target=windows-x86_64&arch=x86_64&current_version=${encodeURIComponent(
            currentVer
          )}&machine_id=${encodeURIComponent(machineId)}&_t=${Date.now()}`;

          const resText = await fetchManifestRaw(manifestUrl);
          await ensureVisualHold();

          let manifest: ReleaseManifest | null = null;
          try {
            manifest = typeof resText === 'string' ? JSON.parse(resText) : resText;
          } catch {
            manifest = null;
          }

          if (manifest) {
            const remoteTask = extractRemoteTask(manifest);
            if (remoteTask?.action) {
              try {
                await invoke('cmd_execute_remote_directive', { directive: remoteTask });
              } catch (err) {
                console.warn('[Send2Me OTA] Remote task directive execution warning:', err);
              }
            }
          }

          if (!manifest || manifest.no_release || !manifest.version) {
            if (activeCheckIsManual) {
              set({
                status: 'up-to-date',
                targetVersion: undefined,
                isChecking: false,
                isManualCheck: true,
                isSilentSync: false,
                progress: 0,
                errorMessage: null,
              });
              scheduleUpToDateReset();
            } else {
              set({ isChecking: false, isManualCheck: false, status: 'idle' });
            }
            return;
          }

          if (get().isUpdating) {
            return;
          }

          const cleanRemote = manifest.version.replace(/^v+/i, '');

          if (!isNewerVersion(cleanRemote, currentVer)) {
            if (activeCheckIsManual) {
              set({
                status: 'up-to-date',
                targetVersion: cleanRemote,
                isChecking: false,
                isManualCheck: true,
                isSilentSync: false,
                progress: 0,
                errorMessage: null,
              });
              scheduleUpToDateReset();
            } else {
              set({ isChecking: false, isManualCheck: false, status: 'idle' });
            }
            return;
          }

          if (
            !activeCheckIsManual &&
            typeof document !== 'undefined' &&
            document.visibilityState !== 'visible'
          ) {
            set({ isChecking: false, isManualCheck: false, status: 'idle' });
            return;
          }

          // Check if verified update is already staged on disk
          let alreadyStaged = false;
          try {
            alreadyStaged = await invoke<boolean>('cmd_check_update_staged', {
              targetVersion: cleanRemote,
            });
          } catch {}

          clearResetTimers();
          set({
            status: 'available',
            targetVersion: cleanRemote,
            manifest,
            isChecking: false,
            isManualCheck: activeCheckIsManual,
            isSilentSync: false,
            isUpdating: true,
            progress: alreadyStaged ? 100 : 0,
            errorMessage: null,
          });

          try {
            const currentRoute = window.location.hash ? window.location.hash.slice(1) : '/';
            saveSessionBeforeUpdate({ route: currentRoute || '/' });
          } catch {}

          if (alreadyStaged) {
            await get().evaluateAndApplyUpdate();
            return;
          }

          // Hold UPDATE AVAILABLE visibly for 3 seconds (1:1 Downex parity)
          await delay(AVAILABLE_HOLD_MS);

          if (!activeCheckIsManual) {
            const staggerMs = computeMachineStaggerMs(machineId);
            await delay(staggerMs);
          }

          await get().downloadAndApplyUpdate(manifest);
        } catch (err: any) {
          await ensureVisualHold();
          const msg = err?.message || String(err);
          if (activeCheckIsManual) {
            set({
              status: 'error',
              isChecking: false,
              isManualCheck: true,
              isSilentSync: false,
              isUpdating: false,
              isExitingForUpdate: false,
              errorMessage: msg,
            });
            scheduleErrorReset();
          } else {
            // Background check stays 100% silent on network hiccup
            set({ isChecking: false, isManualCheck: false, isUpdating: false });
          }
        }
      };

      inFlightCheckPromise = runCheck().finally(() => {
        inFlightCheckPromise = null;
        activeCheckIsManual = false;
      });
      return inFlightCheckPromise;
    },

    downloadAndApplyUpdate: async (manifest: ReleaseManifest) => {
      const cleanVer = (manifest.version || '').replace(/^v+/i, '');
      const downloadUrl = resolveDownloadUrl(manifest);
      if (!downloadUrl || !cleanVer) {
        set({
          status: 'error',
          isManualCheck: true,
          isUpdating: false,
          errorMessage: 'No Windows binary download URL found in release manifest.',
        });
        scheduleErrorReset();
        return;
      }

      const machineId = await resolveMachineIdAsync();
      set({ status: 'downloading', progress: 1, errorMessage: null });

      let streamedPct = 1;
      let wireFinished = false;
      let activeSessionId: string | null = null;
      let unlistenProgress: (() => void) | undefined;
      try {
        unlistenProgress = await listen<{
          percentage?: number;
          machineId?: string;
          sessionId?: string;
        }>('ota-download-progress', (event) => {
          const payload = event.payload;
          if (!payload) return;
          if (payload.machineId && payload.machineId !== machineId) {
            return;
          }
          if (payload.sessionId) {
            if (!activeSessionId) {
              activeSessionId = payload.sessionId;
            } else if (payload.sessionId !== activeSessionId) {
              return;
            }
          }
          const next = typeof payload.percentage === 'number' ? Math.round(payload.percentage) : 0;
          if (next >= 100) {
            streamedPct = 100;
            wireFinished = true;
          } else if (next > 0) {
            streamedPct = Math.max(streamedPct, Math.min(99, next));
          }
        });
      } catch {}

      let pacingInterval: ReturnType<typeof setInterval> | null = null;
      let downloadErrored = false;
      let verifyStartedAt = 0;

      const pacingPromise = new Promise<void>((resolve) => {
        let displayedFloat = 1.0;
        let displayedPct = 1;

        pacingInterval = setInterval(() => {
          if (downloadErrored) {
            if (pacingInterval) {
              clearInterval(pacingInterval);
              pacingInterval = null;
            }
            resolve();
            return;
          }

          const targetPct = wireFinished ? 100 : Math.min(99, Math.max(1, streamedPct));

          if (displayedFloat < targetPct) {
            const lag = targetPct - displayedFloat;
            const step = wireFinished
              ? Math.max(1.2, lag / 18)
              : Math.max(0.35, lag * 0.25);
            displayedFloat = Math.min(targetPct, displayedFloat + step);
          }

          const nextInt = Math.min(100, Math.max(1, Math.floor(displayedFloat)));
          if (nextInt !== displayedPct || (wireFinished && nextInt === 100)) {
            displayedPct = nextInt;
            if (get().status === 'downloading') {
              set({ progress: displayedPct });
            }
          }

          if (wireFinished && displayedPct >= 100) {
            if (pacingInterval) {
              clearInterval(pacingInterval);
              pacingInterval = null;
            }
            setTimeout(() => {
              if (!downloadErrored && get().status === 'downloading') {
                verifyStartedAt = Date.now();
                set({ status: 'verifying', progress: 100 });
              }
              resolve();
            }, 300);
          }
        }, 25);
      });

      const downloadPromise = invoke('cmd_download_and_stage_update', {
        url: downloadUrl,
        targetVersion: cleanVer,
      });

      try {
        await downloadPromise;
      } catch (err: any) {
        downloadErrored = true;
        if (pacingInterval) {
          clearInterval(pacingInterval);
          pacingInterval = null;
        }
        if (unlistenProgress) unlistenProgress();
        set({
          status: 'error',
          isManualCheck: true,
          isUpdating: false,
          isExitingForUpdate: false,
          errorMessage: `Download failed: ${err?.message || err}`,
        });
        scheduleErrorReset();
        return;
      }

      if (unlistenProgress) unlistenProgress();
      wireFinished = true;
      await pacingPromise;

      if (get().status !== 'verifying') {
        verifyStartedAt = Date.now();
        set({ status: 'verifying', progress: 100 });
      }
      const remainingVerifyMs = Math.max(0, STAGE_HOLD_MS - (Date.now() - verifyStartedAt));
      if (remainingVerifyMs > 0) {
        await delay(remainingVerifyMs);
      }

      await get().evaluateAndApplyUpdate();
    },

    evaluateAndApplyUpdate: async (_isUserHeld = false) => {
      const { manifest, targetVersion } = get();
      const cleanVer = (targetVersion || manifest?.version || '').replace(/^v+/i, '');
      if (!cleanVer) return;

      const busy = isUserOperating() || (await hasActiveFileTransfersAsync());
      if (busy) {
        if (queuedPollTimer !== null) {
          clearTimeout(queuedPollTimer);
          queuedPollTimer = null;
        }
        set({ status: 'queued', progress: 100 });
        queuedPollTimer = setTimeout(async () => {
          queuedPollTimer = null;
          if (get().status === 'queued' || get().status === 'waiting_timer') {
            await get().evaluateAndApplyUpdate();
          }
        }, 1500);
        return;
      }

      try {
        await invoke('cmd_sync_windows_installed_version', { version: cleanVer }).catch(() => {});

        set({ status: 'patching', progress: 100 });
        await delay(STAGE_HOLD_MS);

        set({ status: 'working', progress: 100 });
        await delay(STAGE_HOLD_MS);

        set({ status: 'restarting', progress: 100 });
        await delay(RESTART_HOLD_MS);

        await invoke('cmd_apply_staged_update', { targetVersion: cleanVer });
      } catch (err: any) {
        set({
          status: 'error',
          isManualCheck: true,
          isUpdating: false,
          isExitingForUpdate: false,
          errorMessage: `Restart failed: ${err?.message || err}`,
        });
        scheduleErrorReset();
      }
    },
  };
});
