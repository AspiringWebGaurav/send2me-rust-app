import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { downloadDir, homeDir } from '@tauri-apps/api/path';
import { open } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  Check,
  Copy,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useAppStore } from '../stores/useAppStore';
import { useUpdateStore } from '../stores/useUpdateStore';
import { useNavigationStore } from '../stores/useNavigationStore';
import { useHardwareBanStore } from '../stores/useHardwareBanStore';
import { useNotificationStore } from '../stores/useNotificationStore';
import { useDeviceStore } from '../stores/useDeviceStore';
import { useHistoryStore } from '../stores/useHistoryStore';
import { ConfirmModal } from '../components/ConfirmModal';
import type { SystemConcurrencyProfile } from '../models/settings';

interface SettingsViewProps {
  darkMode: boolean;
  onSetDarkMode: (isDark: boolean) => void;
}

const ToggleSwitch: React.FC<{ checked: boolean; onChange: () => void; label: string }> = ({
  checked,
  onChange,
  label,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={onChange}
    className={`relative w-9 h-5 rounded-full flex items-center transition-colors shrink-0 cursor-pointer ${
      checked
        ? 'bg-zinc-950 dark:bg-zinc-100'
        : 'bg-zinc-200 dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700'
    }`}
  >
    <span
      className={`absolute w-3.5 h-3.5 rounded-full transition-transform ${
        checked
          ? 'translate-x-4.5 bg-white dark:bg-zinc-950'
          : 'translate-x-0.5 bg-white dark:bg-zinc-400'
      }`}
    />
  </button>
);

export const SettingsView: React.FC<SettingsViewProps> = ({ darkMode, onSetDarkMode }) => {
  const settings = useSettingsStore((s) => s.settings);
  const fetchSettings = useSettingsStore((s) => s.fetchSettings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const appInfo = useAppStore((s) => s.appInfo);
  const currentVersion = useUpdateStore((s) => s.currentVersion);
  const isChecking = useUpdateStore((s) => s.isChecking);
  const checkForUpdates = useUpdateStore((s) => s.checkForUpdates);
  const hwid = useHardwareBanStore((s) => s.hwid);
  const localDevice = useDeviceStore((s) => s.localDevice);
  const trustedDevices = useDeviceStore((s) => s.trustedDevices);
  const historyRecords = useHistoryStore((s) => s.records);
  const clearHistory = useHistoryStore((s) => s.clearHistory);

  const settingsSubTab = useNavigationStore((s) => s.settingsSubTab);
  const clearSettingsSubTab = useNavigationStore((s) => s.clearSettingsSubTab);

  const [tab, setTab] = useState<'general' | 'sync' | 'about'>(
    () => useNavigationStore.getState().settingsSubTab ?? 'general'
  );
  const [copiedHwid, setCopiedHwid] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedFooterHwid, setCopiedFooterHwid] = useState(false);
  const [isUninstalling, setIsUninstalling] = useState(false);
  const [modalAction, setModalAction] = useState<
    'clear_history' | 'optimize' | 'reset' | 'uninstall' | null
  >(null);
  const [networkOnline, setNetworkOnline] = useState(true);
  const [firewallAllowed, setFirewallAllowed] = useState(true);
  const [isOptimizing, setIsOptimizing] = useState(false);
  const [optimizedDone, setOptimizedDone] = useState(false);
  const [concurrencyProfile, setConcurrencyProfile] = useState<SystemConcurrencyProfile | null>(null);

  useEffect(() => {
    void fetchSettings();
    invoke<boolean>('get_network_status')
      .then((ok) => setNetworkOnline(Boolean(ok)))
      .catch(() => {});
    invoke<boolean>('check_firewall_permission')
      .then((ok) => setFirewallAllowed(Boolean(ok)))
      .catch(() => {});
    invoke<SystemConcurrencyProfile>('get_system_concurrency_profile')
      .then((profile) => setConcurrencyProfile(profile))
      .catch(() => {});
  }, [fetchSettings]);

  useEffect(() => {
    if (settingsSubTab) {
      setTab(settingsSubTab);
      if (settingsSubTab === 'sync') {
        requestAnimationFrame(() => {
          document.getElementById('settings-folder-sync')?.scrollIntoView({
            behavior: 'smooth',
            block: 'center',
          });
        });
      }
      clearSettingsSubTab();
    }
  }, [settingsSubTab, clearSettingsSubTab]);

  const resolveDownloadsPath = async (rawPath: string): Promise<string> => {
    const trimmed = (rawPath || '').trim();
    if (!trimmed || trimmed === '~/Downloads' || trimmed === '~\\Downloads') {
      try {
        return await downloadDir();
      } catch {}
    }
    if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
      try {
        const home = await homeDir();
        const sep = home.endsWith('\\') || home.endsWith('/') ? '' : '\\';
        return `${home}${sep}${trimmed.slice(2)}`;
      } catch {}
    }
    return trimmed;
  };

  const handleSelectFolder = async () => {
    if (!settings) return;
    try {
      const resolved = await resolveDownloadsPath(settings.downloadsFolder);
      const selected = await open({
        directory: true,
        multiple: false,
        defaultPath: resolved || undefined,
        title: 'Choose default receive folder',
      });
      if (selected && typeof selected === 'string') {
        await updateSettings({ downloadsFolder: selected });
      }
    } catch {}
  };

  const handleOpenFolder = async () => {
    if (!settings) return;
    try {
      await invoke('open_receive_folder', { path: settings.downloadsFolder });
    } catch (e) {
      useNotificationStore.getState().addNotification({
        type: 'error',
        title: 'Could not open folder',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  };

  const handleRequestFirewall = async () => {
    try {
      const ok = await invoke<boolean>('request_firewall_permission');
      setFirewallAllowed(Boolean(ok));
      if (!ok) {
        await invoke('open_firewall_settings').catch(() => {});
      }
    } catch {
      await invoke('open_firewall_settings').catch(() => {});
    }
  };

  const handleOpenFirewallSettings = async () => {
    await invoke('open_firewall_settings').catch(() => {});
  };

  const handleOptimizeAndClean = async () => {
    if (isOptimizing) return;
    setIsOptimizing(true);
    try {
      await invoke('cmd_clean_superseded_old_binaries').catch(() => false);
      await invoke('cmd_trim_memory').catch(() => false);
      setModalAction(null);
      setOptimizedDone(true);
      window.setTimeout(() => setOptimizedDone(false), 2200);
      useNotificationStore.getState().addNotification({
        type: 'info',
        title: 'System optimized',
        message: 'Superseded update files and unused memory were cleaned.',
      });
    } finally {
      setIsOptimizing(false);
    }
  };

  const handleClearHistory = async () => {
    await clearHistory();
    setModalAction(null);
    useNotificationStore.getState().addNotification({
      type: 'info',
      title: 'History cleared',
      message: 'Transfer history has been removed.',
    });
  };

  const handleResetDefaults = async () => {
    if (!settings) return;
    await updateSettings({
      autoAcceptTransfers: false,
      autoUpdate: true,
      autoStart: true,
      startMinimized: false,
      notificationsEnabled: true,
      animationsEnabled: true,
      autoConcurrency: true,
      transferEngineMode: concurrencyProfile?.recommendedMode ?? 'balanced',
      maxParallelConnections: concurrencyProfile?.recommendedConnections ?? 8,
      autoResumeTransfers: true,
      enableFolderSync: false,
    });
    setModalAction(null);
    useNotificationStore.getState().addNotification({
      type: 'info',
      title: 'Preferences reset',
      message: 'Recommended defaults have been restored.',
    });
  };

  const handleUninstall = async () => {
    setIsUninstalling(true);
    try {
      await invoke('uninstall_application');
    } catch (e) {
      useNotificationStore.getState().addNotification({
        type: 'error',
        title: 'Uninstall failed',
        message: e instanceof Error ? e.message : String(e),
      });
      setIsUninstalling(false);
      setModalAction(null);
    }
  };

  const openExternalUrl = (url: string) => {
    void openUrl(url).catch(() => {
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  };

  const cleanVer = (currentVersion || appInfo?.version || '0.0.1').replace(/^v+/i, '');
  const ownCode = (localDevice?.pairingCode || '....').toUpperCase();

  return (
    <div className="h-full flex flex-col px-4 pt-3 pb-0 gap-3 overflow-hidden select-none">
      <div className="flex items-center justify-between shrink-0">
        <div>
          <div className="text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
            PREFERENCES
          </div>
          <h1 className="text-[19px] font-bold tracking-tight text-zinc-950 dark:text-zinc-50 leading-tight">
            Settings.
          </h1>
        </div>

        <div className="flex items-center border border-zinc-200 dark:border-zinc-800 rounded p-0.5 bg-zinc-50 dark:bg-zinc-900 text-[10.5px] font-mono-tabular">
          {(
            [
              { id: 'general', label: 'General' },
              { id: 'sync', label: 'Engine' },
              { id: 'about', label: 'About' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`h-6 px-3 rounded-xs font-semibold uppercase cursor-pointer ${
                tab === item.id
                  ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950'
                  : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/60 divide-y divide-zinc-100 dark:divide-zinc-800/80">
        {!settings ? (
          <div className="p-6 text-[12px] text-zinc-400 font-mono-tabular">Loading settings...</div>
        ) : tab === 'general' ? (
          <>
            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-[12.5px] font-semibold">Receive Folder</div>
                <div
                  className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate max-w-[280px]"
                  title={settings.downloadsFolder}
                >
                  {settings.downloadsFolder}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleOpenFolder()}
                  title="Open receive folder in Explorer"
                  className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-[11px] font-mono-tabular font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <FolderOpen className="w-3 h-3" />
                  <span>Open</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSelectFolder()}
                  className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-mono-tabular font-semibold cursor-pointer"
                >
                  Change
                </button>
              </div>
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[12.5px] font-semibold">
                    Auto-Accept Trusted Transfers
                  </span>
                  <span className="text-[10px] font-mono-tabular px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">
                    {trustedDevices.length} paired
                  </span>
                </div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Accept incoming transfers automatically from paired devices
                </div>
              </div>
              <ToggleSwitch
                checked={settings.autoAcceptTransfers}
                onChange={() =>
                  void updateSettings({ autoAcceptTransfers: !settings.autoAcceptTransfers })
                }
                label="Toggle auto accept"
              />
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">Start with Windows</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Keep Send2Me standing by in the system tray on boot
                </div>
              </div>
              <ToggleSwitch
                checked={settings.autoStart ?? true}
                onChange={() => void updateSettings({ autoStart: !(settings.autoStart ?? true) })}
                label="Toggle autostart"
              />
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">Start Minimized to Tray</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Launch quietly into the background without opening the window
                </div>
              </div>
              <ToggleSwitch
                checked={settings.startMinimized}
                onChange={() =>
                  void updateSettings({ startMinimized: !settings.startMinimized })
                }
                label="Toggle start minimized"
              />
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">Desktop Notifications</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Alert when transfers complete or arrive
                </div>
              </div>
              <ToggleSwitch
                checked={settings.notificationsEnabled}
                onChange={() =>
                  void updateSettings({ notificationsEnabled: !settings.notificationsEnabled })
                }
                label="Toggle notifications"
              />
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">Appearance</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Light default or Dark workspace theme
                </div>
              </div>
              <div className="inline-flex items-center border border-zinc-200 dark:border-zinc-700 rounded p-0.5 bg-zinc-50 dark:bg-zinc-950 text-[10.5px] font-mono-tabular">
                <button
                  type="button"
                  onClick={() => {
                    if (darkMode) onSetDarkMode(false);
                  }}
                  className={`h-6 px-2.5 rounded-xs font-semibold cursor-pointer ${
                    !darkMode
                      ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950'
                      : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  Light
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!darkMode) onSetDarkMode(true);
                  }}
                  className={`h-6 px-2.5 rounded-xs font-semibold cursor-pointer ${
                    darkMode
                      ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950'
                      : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  Dark
                </button>
              </div>
            </div>
          </>
        ) : tab === 'sync' ? (
          <>
            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[12.5px] font-semibold">P2P Network &amp; Firewall</span>
                  <span
                    className={`inline-flex items-center gap-1 text-[10px] font-mono-tabular px-1.5 py-0.5 rounded border ${
                      networkOnline && firewallAllowed
                        ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                        : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25'
                    }`}
                  >
                    {firewallAllowed ? (
                      <Shield className="w-2.5 h-2.5" />
                    ) : (
                      <ShieldAlert className="w-2.5 h-2.5" />
                    )}
                    <span>
                      {networkOnline ? 'P2P Ready' : 'Offline'} &bull;{' '}
                      {firewallAllowed ? 'Firewall OK' : 'Blocked'}
                    </span>
                  </span>
                </div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Direct QUIC port access for LAN &amp; WAN peer transfers
                </div>
              </div>
              {firewallAllowed ? (
                <button
                  type="button"
                  onClick={() => void handleOpenFirewallSettings()}
                  className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-[11px] font-mono-tabular font-medium cursor-pointer shrink-0"
                >
                  Firewall Rules
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleRequestFirewall()}
                  className="h-7 px-2.5 rounded border border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200 text-[11px] font-mono-tabular font-semibold cursor-pointer shrink-0"
                >
                  Allow Firewall
                </button>
              )}
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">QUIC Stream Concurrency</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  {concurrencyProfile
                    ? settings.autoConcurrency !== false
                      ? `Auto-detected ${concurrencyProfile.recommendedConnections}x for ${concurrencyProfile.cpuCores} cores, ${Math.max(1, Math.round(concurrencyProfile.totalRamMb / 1024))} GB RAM (${concurrencyProfile.tierLabel})`
                      : `Manual ${settings.maxParallelConnections}x · Recommended ${concurrencyProfile.recommendedConnections}x for ${concurrencyProfile.cpuCores} cores, ${Math.max(1, Math.round(concurrencyProfile.totalRamMb / 1024))} GB RAM`
                    : 'Parallel streams for direct LAN & multi-file throughput'}
                </div>
              </div>
              <div className="inline-flex items-center border border-zinc-200 dark:border-zinc-700 rounded p-0.5 bg-zinc-50 dark:bg-zinc-950 text-[10.5px] font-mono-tabular shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    void updateSettings({
                      autoConcurrency: true,
                      transferEngineMode: concurrencyProfile?.recommendedMode ?? 'balanced',
                      maxParallelConnections:
                        concurrencyProfile?.recommendedConnections ?? settings.maxParallelConnections,
                    })
                  }
                  className={`h-6 px-2.5 rounded-xs font-semibold cursor-pointer ${
                    settings.autoConcurrency !== false
                      ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950'
                      : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  {concurrencyProfile
                    ? `Auto (${concurrencyProfile.recommendedConnections}x)`
                    : 'Auto'}
                </button>
                {(
                  concurrencyProfile?.options ?? [
                    { mode: 'balanced' as const, label: '8x', connections: 8 },
                    { mode: 'medium' as const, label: '16x', connections: 16 },
                    { mode: 'max_throughput' as const, label: '32x', connections: 32 },
                  ]
                ).map((opt) => (
                  <button
                    key={opt.mode}
                    type="button"
                    onClick={() =>
                      void updateSettings({
                        autoConcurrency: false,
                        transferEngineMode: opt.mode,
                        maxParallelConnections: opt.connections,
                      })
                    }
                    className={`h-6 px-2.5 rounded-xs font-semibold cursor-pointer ${
                      settings.autoConcurrency === false && settings.transferEngineMode === opt.mode
                        ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950'
                        : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">Auto-Resume Interrupted Transfers</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Re-request missing chunks automatically on brief packet drops
                </div>
              </div>
              <ToggleSwitch
                checked={settings.autoResumeTransfers}
                onChange={() =>
                  void updateSettings({ autoResumeTransfers: !settings.autoResumeTransfers })
                }
                label="Toggle auto resume"
              />
            </div>

            <div id="settings-folder-sync" className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">Folder Sync</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Mirror bonded folders live between trusted devices
                </div>
              </div>
              <ToggleSwitch
                checked={settings.enableFolderSync}
                onChange={() =>
                  void updateSettings({ enableFolderSync: !settings.enableFolderSync })
                }
                label="Toggle folder sync"
              />
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">UI Motion</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Smooth interface transitions across Send / Receive panels
                </div>
              </div>
              <ToggleSwitch
                checked={settings.animationsEnabled}
                onChange={() =>
                  void updateSettings({ animationsEnabled: !settings.animationsEnabled })
                }
                label="Toggle animations"
              />
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">Storage &amp; Memory Maintenance</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Clear transfer logs ({historyRecords.length}) or sweep stale cache &amp; RAM
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={historyRecords.length === 0}
                  onClick={() => setModalAction('clear_history')}
                  className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-[10.5px] font-mono-tabular font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Clear History
                </button>
                <button
                  type="button"
                  disabled={isOptimizing}
                  onClick={() => setModalAction('optimize')}
                  className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-[10.5px] font-mono-tabular font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  {optimizedDone ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-500" />
                      <span>Cleaned</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3 h-3" />
                      <span>{isOptimizing ? 'Cleaning...' : 'Optimize'}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">Send2Me for Windows</div>
                <div className="text-[11px] font-mono-tabular text-zinc-500 dark:text-zinc-400">
                  Version v{cleanVer} &bull; {appInfo?.os || 'Windows'} {appInfo?.arch || 'x64'}
                </div>
              </div>
              <button
                type="button"
                disabled={isChecking}
                onClick={() => void checkForUpdates(false)}
                className="h-7 px-3 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] font-mono-tabular font-semibold inline-flex items-center gap-1.5 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${isChecking ? 'animate-spin' : ''}`} />
                <span>Check updates</span>
              </button>
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">Automatic Background Updates</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Keep Send2Me up to date silently with verified binary handoffs
                </div>
              </div>
              <ToggleSwitch
                checked={settings.autoUpdate}
                onChange={() => void updateSettings({ autoUpdate: !settings.autoUpdate })}
                label="Toggle auto update"
              />
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">This Device &amp; Connect Code</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  {localDevice?.name || 'Local PC'} &bull; Permanent local peer code
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-[11.5px] font-bold tracking-[0.16em] px-2.5 py-1 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950">
                  {ownCode}
                </span>
                <button
                  type="button"
                  disabled={!localDevice?.pairingCode}
                  onClick={() => {
                    if (!localDevice?.pairingCode) return;
                    navigator.clipboard.writeText(localDevice.pairingCode);
                    setCopiedCode(true);
                    window.setTimeout(() => setCopiedCode(false), 1800);
                  }}
                  className="h-7 px-2 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  {copiedCode ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-zinc-500" />
                  )}
                </button>
              </div>
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">Hardware ID</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Device identifier for ecosystem integrity
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-[11px] px-2 py-1 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 select-all">
                  {hwid || 'Detecting...'}
                </span>
                <button
                  type="button"
                  disabled={!hwid}
                  onClick={() => {
                    if (!hwid) return;
                    navigator.clipboard.writeText(hwid);
                    setCopiedHwid(true);
                    window.setTimeout(() => setCopiedHwid(false), 1800);
                  }}
                  className="h-7 px-2 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  {copiedHwid ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-zinc-500" />
                  )}
                </button>
              </div>
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">Reset Preferences</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Restore recommended defaults without removing paired devices
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalAction('reset')}
                className="h-7 px-3 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-[11px] font-mono-tabular font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">Uninstall Send2Me</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Cleanly remove application files and tray startup entry
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalAction('uninstall')}
                className="h-7 px-3 rounded border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-[11px] font-mono-tabular font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>Uninstall</span>
              </button>
            </div>
          </>
        )}
      </div>

      {/* Minimal Footer (Exact symmetric spacing above and below Terms • Privacy Policy, centered) */}
      <div
        data-testid="settings-footer"
        className="mt-0 pt-2.5 pb-[11px] border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-center gap-2.5 text-[11px] leading-none shrink-0 text-zinc-500 dark:text-zinc-400"
      >
        <button
          type="button"
          onClick={() => openExternalUrl('https://s2m.apps.gauravpatil.site/terms')}
          className="hover:underline cursor-pointer hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors leading-none py-0 my-0 inline-flex items-center"
        >
          Terms
        </button>
        <span className="leading-none select-none inline-flex items-center">&bull;</span>
        <button
          type="button"
          onClick={() => openExternalUrl('https://s2m.apps.gauravpatil.site/privacy')}
          className="hover:underline cursor-pointer hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors leading-none py-0 my-0 inline-flex items-center"
        >
          Privacy Policy
        </button>
        <span className="leading-none select-none inline-flex items-center">&bull;</span>
        <span
          className="font-mono text-[10px] text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 transition-colors cursor-pointer select-all inline-flex items-center gap-1"
          title="Click to copy Hardware ID"
          onClick={() => {
            if (hwid) {
              void navigator.clipboard.writeText(hwid);
              setCopiedFooterHwid(true);
              window.setTimeout(() => setCopiedFooterHwid(false), 2000);
            }
          }}
        >
          <span>ID: {hwid || 'S2M-INITIALIZING'}</span>
          {copiedFooterHwid && (
            <span className="text-emerald-500 text-[9px] font-sans font-bold">COPIED</span>
          )}
        </span>
      </div>
      <ConfirmModal
        isOpen={modalAction !== null}
        onClose={() => setModalAction(null)}
        isBusy={isOptimizing || isUninstalling}
        tone={
          modalAction === 'clear_history' || modalAction === 'uninstall'
            ? 'danger'
            : 'primary'
        }
        title={
          modalAction === 'clear_history'
            ? 'Clear Transfer History?'
            : modalAction === 'optimize'
            ? 'Optimize Storage & Memory?'
            : modalAction === 'reset'
            ? 'Reset Preferences?'
            : 'Uninstall Send2Me?'
        }
        description={
          modalAction === 'clear_history'
            ? `This will permanently remove all ${historyRecords.length} transfer log entries.`
            : modalAction === 'optimize'
            ? 'Sweeps superseded update artifacts (.old/.tmp) and trims unused working-set memory.'
            : modalAction === 'reset'
            ? 'Restores recommended default preferences without removing your paired devices.'
            : 'Launches the clean uninstaller to remove Send2Me files and tray startup entry.'
        }
        confirmLabel={
          modalAction === 'clear_history'
            ? 'Confirm Clear'
            : modalAction === 'optimize'
            ? 'Optimize Now'
            : modalAction === 'reset'
            ? 'Confirm Reset'
            : 'Uninstall'
        }
        onConfirm={async () => {
          if (modalAction === 'clear_history') await handleClearHistory();
          else if (modalAction === 'optimize') await handleOptimizeAndClean();
          else if (modalAction === 'reset') await handleResetDefaults();
          else if (modalAction === 'uninstall') await handleUninstall();
        }}
      />
    </div>
  );
};
