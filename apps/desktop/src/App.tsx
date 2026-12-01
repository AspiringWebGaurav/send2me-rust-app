import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ArrowDownLeft, X } from 'lucide-react';
import { Send2MeWindowHeader } from './components/Send2MeWindowHeader';
import { Send2MeSidebar } from './components/Send2MeSidebar';
import { HardwareBannedView } from './components/HardwareBannedView';
import { BindTermsModal } from './components/BindTermsModal';
import { ConfirmModal } from './components/ConfirmModal';
import { TransferView } from './views/TransferView';
import { ActiveView } from './views/ActiveView';
import { HistoryView } from './views/HistoryView';
import { DevicesView } from './views/DevicesView';
import { SyncView } from './views/SyncView';
import { DriveView } from './views/DriveView';
import { SettingsView } from './views/SettingsView';
import { useAppStore } from './stores/useAppStore';
import { useDeviceStore } from './stores/useDeviceStore';
import { useSettingsStore } from './stores/useSettingsStore';
import { useTransferStore } from './stores/useTransferStore';
import { useHistoryStore } from './stores/useHistoryStore';
import { useSyncStore } from './stores/useSyncStore';
import { useDriveStore } from './stores/useDriveStore';
import { useUpdateStore } from './stores/useUpdateStore';
import { useNavigationStore } from './stores/useNavigationStore';
import { useHardwareBanStore } from './stores/useHardwareBanStore';
import { useNotificationStore } from './stores/useNotificationStore';
import { isTransferActive } from './lib/transferStatus';
import { formatFileSize } from './utils/formatters';
import {
  ensureDirectiveStreamConnected,
  initHardwareEventService,
} from './services/hardwareEventService';

const THEME_STORAGE_KEY = 'send2me_theme';

export default function App() {
  const fetchAppInfo = useAppStore((s) => s.fetchAppInfo);
  const fetchLocalDevice = useDeviceStore((s) => s.fetchLocalDevice);
  const fetchTrustedDevices = useDeviceStore((s) => s.fetchTrustedDevices);
  const fetchSettings = useSettingsStore((s) => s.fetchSettings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const settings = useSettingsStore((s) => s.settings);

  const activeTransfers = useTransferStore((s) => s.activeTransfers);
  const pendingRequests = useTransferStore((s) => s.pendingRequests);
  const respondToRequest = useTransferStore((s) => s.respondToRequest);
  const diskSpaceAlert = useTransferStore((s) => s.diskSpaceAlert);
  const clearDiskSpaceAlert = useTransferStore((s) => s.clearDiskSpaceAlert);
  const initTransferListeners = useTransferStore((s) => s.initListeners);
  const fetchActiveTransfers = useTransferStore((s) => s.fetchActiveTransfers);

  const fetchHistory = useHistoryStore((s) => s.fetchHistory);
  const initSyncListeners = useSyncStore((s) => s.initListeners);
  const fetchBondedDevices = useSyncStore((s) => s.fetchBondedDevices);
  const pendingBindPrompts = useSyncStore((s) => s.pendingBindPrompts);
  const finalizeBindPrompts = useSyncStore((s) => s.finalizeBindPrompts);
  const respondToBindPrompt = useSyncStore((s) => s.respondToBindPrompt);
  const finalizeBindRequest = useSyncStore((s) => s.finalizeBindRequest);
  const localDevice = useDeviceStore((s) => s.localDevice);

  const activeTab = useNavigationStore((s) => s.activeTab);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);
  const isBanned = useHardwareBanStore((s) => s.isBanned);
  const isReinstating = useHardwareBanStore((s) => s.isReinstating);
  const notifications = useNotificationStore((s) => s.notifications);
  const removeNotification = useNotificationStore((s) => s.removeNotification);

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem(THEME_STORAGE_KEY) === 'dark';
    } catch {
      return false;
    }
  });

  const applyTheme = (nextDark: boolean, syncSettings = true) => {
    setDarkMode(nextDark);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextDark ? 'dark' : 'light');
    } catch {}
    document.documentElement.classList.toggle('dark', nextDark);
    document.documentElement.style.backgroundColor = nextDark ? '#09090b' : '#ffffff';
    invoke('cmd_set_theme_background', { isDark: nextDark }).catch(() => {});
    if (syncSettings && useSettingsStore.getState().settings) {
      void updateSettings({ theme: nextDark ? 'dark' : 'light' });
    }
  };

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    document.documentElement.style.backgroundColor = darkMode ? '#09090b' : '#ffffff';
    invoke('cmd_set_theme_background', { isDark: darkMode }).catch(() => {});
  }, [darkMode]);

  useEffect(() => {
    if (settings?.animationsEnabled === false) {
      document.documentElement.classList.add('no-animations');
    } else {
      document.documentElement.classList.remove('no-animations');
    }
  }, [settings?.animationsEnabled]);

  // Core Boot Initialization & Multi-Vector OTA Schedule
  useEffect(() => {
    void fetchAppInfo();
    void fetchLocalDevice();
    void fetchTrustedDevices();
    void fetchSettings();
    initTransferListeners();
    void fetchActiveTransfers();
    void fetchHistory();
    initSyncListeners();
    void fetchBondedDevices();
    useDriveStore.getState().initListeners();
    void useDriveStore.getState().fetchDriveState();
    void useUpdateStore.getState().initUpdateBootstrap();
    void useHardwareBanStore.getState().initBanStatus();

    const cleanupHardware = initHardwareEventService();

    // Signal native window ready so frameless window paints with zero white flash
    window.requestAnimationFrame(() => {
      invoke('cmd_notify_dom_ready').catch(() => {});
    });

    const triggerUiUpdateCheck = () => {
      if (useHardwareBanStore.getState().isBanned) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      void useUpdateStore.getState().checkForUpdates(true);
    };

    // 1. Initial UI Open / Startup: Trigger detection strictly when the UI is visible to the user (1:1 Downex)
    const bootUpdateTimer = window.setTimeout(() => {
      triggerUiUpdateCheck();
    }, 1200);

    let lastFocusCheck = Date.now();
    const handleOnline = () => {
      ensureDirectiveStreamConnected();
      triggerUiUpdateCheck();
    };
    const handleFocus = () => {
      ensureDirectiveStreamConnected();
      const now = Date.now();
      if (now - lastFocusCheck > 3000) {
        lastFocusCheck = now;
        triggerUiUpdateCheck();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        ensureDirectiveStreamConnected();
        const now = Date.now();
        if (now - lastFocusCheck > 3000) {
          lastFocusCheck = now;
          triggerUiUpdateCheck();
        }
      }
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    let unlistenTrayUpdate: (() => void) | null = null;
    let unlistenHardwareBan: (() => void) | null = null;
    let cancelled = false;
    listen('tray-check-updates', () => {
      invoke('show_main_window').catch(() => {});
      void useUpdateStore.getState().checkForUpdates(false);
    })
      .then((unsub) => {
        if (cancelled) unsub();
        else unlistenTrayUpdate = unsub;
      })
      .catch(() => {});

    listen<{ is_banned?: boolean; reason?: string }>('send2me-hardware-ban-changed', (event) => {
      useHardwareBanStore
        .getState()
        .setBannedLive(Boolean(event.payload?.is_banned), event.payload?.reason);
    })
      .then((unsub) => {
        if (cancelled) unsub();
        else unlistenHardwareBan = unsub;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      window.clearTimeout(bootUpdateTimer);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (unlistenTrayUpdate) unlistenTrayUpdate();
      if (unlistenHardwareBan) unlistenHardwareBan();
      cleanupHardware();
    };
  }, []);

  // Centralized Flow Auto-Navigation Watcher (Transfer/Devices -> Active -> History)
  const hadActiveRef = useRef(false);
  const completedDuringRunRef = useRef(false);
  const autoNavTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (activeTab !== 'active' && autoNavTimerRef.current !== null) {
      window.clearTimeout(autoNavTimerRef.current);
      autoNavTimerRef.current = null;
    }

    const live = activeTransfers.filter(isTransferActive);
    const hasCompleted = activeTransfers.some((t) => t.status === 'completed');

    if (live.length > 0) {
      if (autoNavTimerRef.current !== null) {
        window.clearTimeout(autoNavTimerRef.current);
        autoNavTimerRef.current = null;
      }
      hadActiveRef.current = true;
      if (hasCompleted) completedDuringRunRef.current = true;

      if (activeTab === 'transfer' || activeTab === 'devices') {
        setActiveTab('active');
      }
      return;
    }

    if (hadActiveRef.current) {
      if (hasCompleted) completedDuringRunRef.current = true;
      hadActiveRef.current = false;

      if (
        activeTab === 'active' &&
        completedDuringRunRef.current &&
        pendingRequests.length === 0
      ) {
        completedDuringRunRef.current = false;
        void fetchHistory();
        autoNavTimerRef.current = window.setTimeout(() => {
          autoNavTimerRef.current = null;
          if (useNavigationStore.getState().activeTab === 'active') {
            setActiveTab('history');
          }
        }, 650);
      } else if (completedDuringRunRef.current) {
        completedDuringRunRef.current = false;
        void fetchHistory();
      }
    }
  }, [activeTransfers, pendingRequests.length, activeTab, setActiveTab, fetchHistory]);

  const currentBindPrompt =
    pendingBindPrompts.length > 0
      ? { data: pendingBindPrompts[0], isSender: false }
      : finalizeBindPrompts.length > 0
      ? { data: finalizeBindPrompts[0], isSender: true }
      : null;

  return (
    <div className="h-screen w-screen flex flex-col bg-white dark:bg-[#09090b] text-zinc-900 dark:text-zinc-100 overflow-hidden border border-zinc-200 dark:border-zinc-800">
      <Send2MeWindowHeader />

      {isReinstating && (
        <div className="flex-1 flex flex-col items-center justify-center bg-white dark:bg-[#09090b] text-center select-none">
          <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-ping mb-3" />
          <div className="text-[13px] font-semibold">Access Restored</div>
          <div className="text-[11px] font-mono-tabular text-zinc-500 mt-1">
            Reconnecting workspace...
          </div>
        </div>
      )}

      {!isReinstating && isBanned && <HardwareBannedView />}

      {!isReinstating && !isBanned && (
        <div className="flex-1 min-h-0 flex overflow-hidden relative">
          <Send2MeSidebar
            darkMode={darkMode}
            onToggleDarkMode={() => applyTheme(!darkMode)}
          />

          <main className="flex-1 min-w-0 min-h-0 bg-[#FAFAFA] dark:bg-zinc-950/60 overflow-hidden relative">
            {activeTab === 'transfer' && <TransferView />}
            {activeTab === 'active' && <ActiveView />}
            {activeTab === 'history' && <HistoryView />}
            {activeTab === 'devices' && <DevicesView />}
            {activeTab === 'sync' && <SyncView />}
            {activeTab === 'drive' && <DriveView />}
            {activeTab === 'settings' && (
              <SettingsView
                darkMode={darkMode}
                onSetDarkMode={(next) => applyTheme(next)}
              />
            )}
          </main>

          {/* Compact Incoming File Prompt if Grabber is on another tab */}
          {pendingRequests.length > 0 && activeTab !== 'transfer' && (() => {
            const isSendingNow =
              useNavigationStore.getState().isSendingInFlight ||
              activeTransfers.some((t) => isTransferActive(t) && t.direction === 'outgoing');
            return (
              <div className="fixed bottom-3 right-3 z-50 w-72 border border-zinc-200 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-900 shadow-lg p-3 space-y-2 select-none">
                <div className="flex items-center gap-1.5 text-[10px] font-mono-tabular font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                  <ArrowDownLeft className="w-3.5 h-3.5" />
                  <span>Incoming from {pendingRequests[0].targetDevice?.name || 'Peer'}</span>
                </div>
                <div className="text-[12.5px] font-semibold truncate">
                  {pendingRequests[0].fileName}
                </div>
                <div className="text-[10.5px] font-mono-tabular text-zinc-500">
                  {formatFileSize(pendingRequests[0].fileSize)}
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={isSendingNow}
                    onClick={() => void respondToRequest(pendingRequests[0].id, false)}
                    className="flex-1 h-7 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Decline
                  </button>
                  <button
                    type="button"
                    disabled={isSendingNow}
                    onClick={() => {
                      void respondToRequest(pendingRequests[0].id, true);
                    }}
                    title={isSendingNow ? 'Disabled while sending' : undefined}
                    className="flex-1 h-7 rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[11px] font-mono-tabular font-bold uppercase cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Accept
                  </button>
                </div>
              </div>
            );
          })()}

          {/* Minimal Notifications Stack */}
          {notifications.length > 0 && (
            <div className="fixed bottom-3 left-3 z-50 space-y-1.5 max-w-[260px]">
              {notifications.slice(-2).map((n) => (
                <div
                  key={n.id}
                  className="border border-zinc-200 dark:border-zinc-700 rounded bg-white dark:bg-zinc-900 shadow-sm px-2.5 py-2 flex items-start justify-between gap-2 text-[11px]"
                >
                  <div className="min-w-0">
                    <div
                      className={`font-semibold truncate ${
                        n.type === 'error'
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-zinc-900 dark:text-zinc-100'
                      }`}
                    >
                      {n.title}
                    </div>
                    {n.message && (
                      <div className="text-zinc-500 dark:text-zinc-400 truncate text-[10px]">
                        {n.message}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => removeNotification(n.id)}
                    className="text-zinc-400 hover:text-zinc-700 shrink-0 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {currentBindPrompt && (
        <BindTermsModal
          isOpen
          onClose={() => {
            if (currentBindPrompt.isSender) {
              void finalizeBindRequest(currentBindPrompt.data.remote_endpoint_id, false);
            } else {
              void respondToBindPrompt(
                currentBindPrompt.data.remote_endpoint_id,
                currentBindPrompt.data.device_name,
                currentBindPrompt.data.os,
                false
              );
            }
          }}
          onRespond={(accept) => {
            if (currentBindPrompt.isSender) {
              void finalizeBindRequest(currentBindPrompt.data.remote_endpoint_id, accept);
            } else {
              void respondToBindPrompt(
                currentBindPrompt.data.remote_endpoint_id,
                currentBindPrompt.data.device_name,
                currentBindPrompt.data.os,
                accept
              );
            }
          }}
          remoteDeviceName={currentBindPrompt.data.device_name}
          remoteOs={currentBindPrompt.data.os}
          localDeviceName={localDevice?.name || 'This PC'}
          localOs={localDevice?.os || 'Windows'}
          isSender={currentBindPrompt.isSender}
        />
      )}

      {diskSpaceAlert && (
        <ConfirmModal
          isOpen
          onClose={clearDiskSpaceAlert}
          onConfirm={() => {
            if (diskSpaceAlert.role === 'receiver') {
              useNavigationStore.getState().setActiveTab('settings');
            }
            clearDiskSpaceAlert();
          }}
          tone="danger"
          title={
            diskSpaceAlert.role === 'receiver'
              ? 'Not Enough Disk Space'
              : 'Receiver Out of Disk Space'
          }
          description={
            diskSpaceAlert.role === 'receiver'
              ? `Cannot save "${diskSpaceAlert.fileName}" (${formatFileSize(diskSpaceAlert.requiredBytes)}) to ${diskSpaceAlert.destinationPath}. Free space available: ${formatFileSize(diskSpaceAlert.availableBytes)}. Choose a folder with more space or free up disk space.`
              : `${diskSpaceAlert.destinationPath} does not have enough free disk space to receive "${diskSpaceAlert.fileName}" (${formatFileSize(diskSpaceAlert.requiredBytes)}).`
          }
          confirmLabel={diskSpaceAlert.role === 'receiver' ? 'Open Settings' : 'OK'}
        />
      )}
    </div>
  );
}
