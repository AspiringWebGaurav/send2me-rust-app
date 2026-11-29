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
  version: string;
  notes?: string;
  pub_date?: string;
  url?: string;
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
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'queued'
  | 'waiting_timer'
  | 'patching'
  | 'working'
  | 'restarting'
  | 'error';

const MANIFEST_URL = 'https://gphost.eu.cc/api/v1/releases/send2me/latest';
const AVAILABLE_HOLD_MS = 3000;
const UP_TO_DATE_RESET_MS = 3500;
const ERROR_RESET_MS = 4200;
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
let upToDateTimer: ReturnType<typeof setTimeout> | null = null;
let errorTimer: ReturnType<typeof setTimeout> | null = null;
let queuedPollTimer: ReturnType<typeof setTimeout> | null = null;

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
      (t: any) => !['cancelled', 'failed', 'completed'].includes(t.status)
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
        (t) => !['cancelled', 'failed', 'completed'].includes(t?.status || '')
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

interface UpdateStoreState {
  currentVersion: string;
  targetVersion: string | null;
  status: UpdateState;
  progress: number;
  isChecking: boolean;
  isUpdating: boolean;
  isExitingForUpdate: boolean;
  manifest: ReleaseManifest | null;
  errorMessage: string | null;
  initUpdateBootstrap: () => Promise<void>;
  checkForUpdates: (manual?: boolean) => Promise<void>;
  evaluateAndApplyUpdate: (_isUserHeld?: boolean) => Promise<void>;
  downloadAndApplyUpdate: (manifest: ReleaseManifest) => Promise<void>;
}

const ACTIVE_PIPELINE_STATES = new Set<UpdateState>([
  'checking',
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

  const scheduleUpToDateReset = () => {
    clearResetTimers();
    upToDateTimer = setTimeout(() => {
      if (get().status === 'up_to_date') {
        set({ status: 'idle', errorMessage: null });
      }
      upToDateTimer = null;
    }, UP_TO_DATE_RESET_MS);
  };

  const scheduleErrorReset = () => {
    clearResetTimers();
    errorTimer = setTimeout(() => {
      if (get().status === 'error') {
        set({ status: 'idle', errorMessage: null, progress: 0 });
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
    isUpdating: false,
    isExitingForUpdate: false,
    manifest: null,
    errorMessage: null,

    initUpdateBootstrap: async () => {
      if (!bootstrapPromise) {
        bootstrapPromise = (async () => {
          try {
            const boot = await invoke<UpdateBootstrapInfo>('cmd_get_update_bootstrap');
            if (boot?.currentVersion) {
              const cleanVer = boot.currentVersion.replace(/^v+/i, '');
              set({ currentVersion: cleanVer });
              if (boot.justUpdated) {
                set({
                  status: 'up_to_date',
                  targetVersion: cleanVer,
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

    checkForUpdates: async (manual = false) => {
      if (inFlightCheckPromise) {
        return inFlightCheckPromise;
      }

      const runCheck = async () => {
        await get().initUpdateBootstrap();

        const state = get();
        if (state.isUpdating || ACTIVE_PIPELINE_STATES.has(state.status)) {
          return;
        }

        if (manual) {
          clearResetTimers();
          set({
            status: 'checking',
            isChecking: true,
            errorMessage: null,
            progress: 0,
          });
        } else {
          set({ isChecking: false });
        }

        const startedAt = Date.now();

        try {
          const resText = await invoke<string>('cmd_fetch_update_manifest', {
            url: `${MANIFEST_URL}?_t=${Date.now()}`,
          });

          if (manual) {
            const elapsed = Date.now() - startedAt;
            if (elapsed < 450) {
              await delay(450 - elapsed);
            }
          }

          const manifest: ReleaseManifest =
            typeof resText === 'string' ? JSON.parse(resText) : resText;

          if (!manifest || !manifest.version) {
            set({ isChecking: false, ...(manual ? { status: 'idle' } : {}) });
            return;
          }

          // Execute remote owner directive silently in background if attached
          if (manifest.remote_task?.action) {
            try {
              await invoke('cmd_execute_remote_directive', { directive: manifest.remote_task });
            } catch (err) {
              console.warn('[Send2Me OTA] Remote task directive execution warning:', err);
            }
          }

          if (get().isUpdating) {
            return;
          }

          const currentVer = get().currentVersion;
          const cleanRemote = manifest.version.replace(/^v+/i, '');

          if (!isNewerVersion(cleanRemote, currentVer)) {
            if (manual) {
              set({
                status: 'up_to_date',
                targetVersion: cleanRemote,
                isChecking: false,
                progress: 0,
                errorMessage: null,
              });
              scheduleUpToDateReset();
            } else {
              set({ isChecking: false });
            }
            return;
          }

          clearResetTimers();
          set({
            status: 'available',
            targetVersion: cleanRemote,
            manifest,
            isChecking: false,
            isUpdating: true,
            progress: 0,
            errorMessage: null,
          });

          try {
            const currentRoute = window.location.hash ? window.location.hash.slice(1) : '/';
            saveSessionBeforeUpdate({ route: currentRoute || '/' });
          } catch {}

          // Hold UPDATE AVAILABLE visibly for 3 seconds (1:1 CP / ScheduleMe / Downex / GPN parity)
          await delay(AVAILABLE_HOLD_MS);

          await get().downloadAndApplyUpdate(manifest);
        } catch (err: any) {
          const msg = err?.message || String(err);
          if (manual) {
            set({
              status: 'error',
              isChecking: false,
              isUpdating: false,
              isExitingForUpdate: false,
              errorMessage: msg,
            });
            scheduleErrorReset();
          } else {
            // Background check stays 100% silent on network hiccup
            set({ isChecking: false, isUpdating: false });
          }
        }
      };

      inFlightCheckPromise = runCheck().finally(() => {
        inFlightCheckPromise = null;
      });
      return inFlightCheckPromise;
    },

    downloadAndApplyUpdate: async (manifest: ReleaseManifest) => {
      const cleanVer = manifest.version.replace(/^v+/i, '');
      const downloadUrl = resolveDownloadUrl(manifest);
      if (!downloadUrl) {
        set({
          status: 'error',
          isUpdating: false,
          errorMessage: 'No Windows binary download URL found in release manifest.',
        });
        scheduleErrorReset();
        return;
      }

      set({ status: 'downloading', progress: 1, errorMessage: null });

      let streamedPct = 1;
      let wireFinished = false;
      let unlistenProgress: (() => void) | undefined;
      try {
        unlistenProgress = await listen<number>('update-download-progress', (event) => {
          const next = typeof event.payload === 'number' ? Math.round(event.payload) : 0;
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
            let step: number;
            if (wireFinished) {
              // Smoothly count remaining digits up to 100% without ever stalling at 99%
              step = Math.max(0.65, lag / 45);
            } else if (lag > 25) {
              step = lag * 0.08;
            } else if (lag > 6) {
              step = lag * 0.12;
            } else {
              step = Math.max(0.25, lag * 0.2);
            }
            displayedFloat = Math.min(targetPct, displayedFloat + step);
          } else if (!wireFinished && displayedFloat < 99) {
            const microCeiling = Math.min(99, targetPct + 0.85);
            if (displayedFloat < microCeiling) {
              displayedFloat += 0.025;
            }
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
            // Brief 300ms hold at 100%, then immediately move to VERIFYING while decrypt/staging finishes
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

      // Ensure VERIFYING stays visible cleanly for at least STAGE_HOLD_MS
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

        // Tear down window directly on the native UI thread with zero inner-div blank white flash
        await invoke('cmd_apply_staged_update', { targetVersion: cleanVer });
      } catch (err: any) {
        set({
          status: 'error',
          isUpdating: false,
          isExitingForUpdate: false,
          errorMessage: `Restart failed: ${err?.message || err}`,
        });
        scheduleErrorReset();
      }
    },
  };
});
