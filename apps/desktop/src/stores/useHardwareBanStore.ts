import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { useNavigationStore, type AppNavTab } from './useNavigationStore';

const PREBAN_UI_SNAPSHOT_KEY = 'send2me_preban_ui_snapshot';
const SIDEBAR_STORAGE_KEY = 'send2me_sidebar_collapsed';

interface PreBanUiSnapshot {
  sidebarCollapsed: boolean;
  activeTab: AppNavTab;
}

export function capturePreBanUiSnapshot(): void {
  if (typeof window === 'undefined') return;
  try {
    if (localStorage.getItem(PREBAN_UI_SNAPSHOT_KEY) !== null) return;
    const savedSidebar = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    const snapshot: PreBanUiSnapshot = {
      sidebarCollapsed: savedSidebar === 'true',
      activeTab: useNavigationStore.getState().activeTab || 'transfer',
    };
    localStorage.setItem(PREBAN_UI_SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {}
}

export function restorePreBanUiSnapshot(): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = localStorage.getItem(PREBAN_UI_SNAPSHOT_KEY);
    let restoredSidebar = localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';

    if (raw) {
      const snapshot = JSON.parse(raw) as Partial<PreBanUiSnapshot>;
      if (typeof snapshot.sidebarCollapsed === 'boolean') {
        restoredSidebar = snapshot.sidebarCollapsed;
        localStorage.setItem(SIDEBAR_STORAGE_KEY, String(restoredSidebar));
      }
      if (snapshot.activeTab) {
        useNavigationStore.getState().setActiveTab(snapshot.activeTab);
      }
      localStorage.removeItem(PREBAN_UI_SNAPSHOT_KEY);
    }

    window.dispatchEvent(
      new CustomEvent('send2me-restore-ui-settings', {
        detail: { sidebarCollapsed: restoredSidebar },
      })
    );
  } catch {}
}

interface HardwareBanState {
  isBanned: boolean;
  isReinstating: boolean;
  hwid: string;
  banReason?: string;
  isInitialized: boolean;
  initBanStatus: () => Promise<void>;
  setReinstating: (val: boolean) => void;
  setBannedLive: (isBanned: boolean, reason?: string) => void;
  enforceBanLive: (reason?: string) => Promise<void>;
  liftBanLive: () => Promise<void>;
}

let initBanInFlight: Promise<void> | null = null;
let liveBanEpoch = 0;

export const useHardwareBanStore = create<HardwareBanState>((set, get) => {
  let initialIsBanned = false;
  let initialReason: string | undefined = undefined;
  if (typeof window !== 'undefined') {
    try {
      initialIsBanned = localStorage.getItem('send2me_is_hardware_banned') === 'true';
      initialReason = localStorage.getItem('send2me_hardware_ban_reason') || undefined;
    } catch {}
  }

  return {
    isBanned: initialIsBanned,
    isReinstating: false,
    hwid: '',
    banReason: initialReason,
    isInitialized: false,

    setReinstating: (val: boolean) => set({ isReinstating: val }),

    initBanStatus: async () => {
      if (initBanInFlight) return initBanInFlight;

      initBanInFlight = (async () => {
        const epochAtStart = liveBanEpoch;
        try {
          const [hardwareId, locallyBanned, localReason] = await Promise.all([
            invoke<string>('cmd_get_silicon_hardware_id')
              .catch(() => invoke<string>('get_hardware_id'))
              .catch(() => ''),
            invoke<boolean>('cmd_check_is_hardware_banned').catch(() => false),
            invoke<string | null>('cmd_get_hardware_ban_reason').catch(() => null),
          ]);

          const normalizedHwid = (hardwareId || '').trim().toUpperCase();
          if (liveBanEpoch !== epochAtStart) {
            if (normalizedHwid) {
              set({ hwid: normalizedHwid, isInitialized: true });
            }
            return;
          }

          let fallbackReason: string | undefined;
          try {
            fallbackReason = localStorage.getItem('send2me_hardware_ban_reason') || undefined;
          } catch {}

          if (locallyBanned) {
            capturePreBanUiSnapshot();
          } else {
            restorePreBanUiSnapshot();
          }

          set({
            isBanned: Boolean(locallyBanned),
            hwid: normalizedHwid || get().hwid,
            banReason: locallyBanned ? localReason || fallbackReason : undefined,
            isInitialized: true,
          });
        } catch {
          set({ isInitialized: true });
        } finally {
          initBanInFlight = null;
        }
      })();

      return initBanInFlight;
    },

    setBannedLive: (isBanned: boolean, reason?: string) => {
      liveBanEpoch += 1;
      try {
        localStorage.setItem('send2me_is_hardware_banned', String(isBanned));
        if (reason && isBanned) {
          localStorage.setItem('send2me_hardware_ban_reason', reason);
        } else if (!isBanned) {
          localStorage.removeItem('send2me_hardware_ban_reason');
        }
        if (isBanned) {
          capturePreBanUiSnapshot();
        } else {
          restorePreBanUiSnapshot();
        }
      } catch {}

      set({
        isBanned,
        banReason: isBanned ? reason || get().banReason : undefined,
        isInitialized: true,
      });
    },

    enforceBanLive: async (reason?: string) => {
      liveBanEpoch += 1;
      capturePreBanUiSnapshot();
      const displayReason =
        reason || 'This is hardware patched. Formatting System and reinstalling App will not bypass this.';

      try {
        localStorage.setItem('send2me_is_hardware_banned', 'true');
        localStorage.setItem('send2me_hardware_ban_reason', displayReason);
      } catch {}

      set({
        isBanned: true,
        isReinstating: false,
        banReason: displayReason,
        isInitialized: true,
      });

      try {
        await invoke('cmd_enforce_hardware_ban', { reason: displayReason });
      } catch {}
    },

    liftBanLive: async () => {
      liveBanEpoch += 1;
      restorePreBanUiSnapshot();

      try {
        localStorage.setItem('send2me_is_hardware_banned', 'false');
        localStorage.removeItem('send2me_hardware_ban_reason');
      } catch {}

      set({
        isBanned: false,
        banReason: undefined,
        isInitialized: true,
      });

      try {
        await invoke('cmd_lift_hardware_ban');
      } catch {}
    },
  };
});
