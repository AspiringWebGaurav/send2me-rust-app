import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Check, Copy, RefreshCw, Trash2 } from 'lucide-react';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useAppStore } from '../stores/useAppStore';
import { useUpdateStore } from '../stores/useUpdateStore';
import { useNavigationStore } from '../stores/useNavigationStore';
import { useHardwareBanStore } from '../stores/useHardwareBanStore';
import { useNotificationStore } from '../stores/useNotificationStore';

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
    className={`relative w-9 h-5 rounded-full flex items-center transition-colors cursor-pointer ${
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

  const settingsSubTab = useNavigationStore((s) => s.settingsSubTab);
  const clearSettingsSubTab = useNavigationStore((s) => s.clearSettingsSubTab);

  const [tab, setTab] = useState<'general' | 'sync' | 'about'>('general');
  const [copiedHwid, setCopiedHwid] = useState(false);
  const [copiedFooterHwid, setCopiedFooterHwid] = useState(false);
  const [isUninstalling, setIsUninstalling] = useState(false);
  const [confirmUninstall, setConfirmUninstall] = useState(false);

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  useEffect(() => {
    if (settingsSubTab) {
      setTab(settingsSubTab);
      clearSettingsSubTab();
    }
  }, [settingsSubTab, clearSettingsSubTab]);

  const handleSelectFolder = async () => {
    if (!settings) return;
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        defaultPath: settings.downloadsFolder,
      });
      if (selected && typeof selected === 'string') {
        await updateSettings({ downloadsFolder: selected });
      }
    } catch {}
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
      setConfirmUninstall(false);
    }
  };

  const openExternalUrl = (url: string) => {
    void openUrl(url).catch(() => {
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  };

  const cleanVer = (currentVersion || appInfo?.version || '0.0.1').replace(/^v+/i, '');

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
              <div>
                <div className="text-[12.5px] font-semibold">Receive Folder</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Default save path for received files
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleSelectFolder()}
                className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-[11px] font-mono truncate max-w-[200px] cursor-pointer"
                title={settings.downloadsFolder}
              >
                {settings.downloadsFolder}
              </button>
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">Auto-Accept Trusted Transfers</div>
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
              <button
                type="button"
                onClick={() => onSetDarkMode(!darkMode)}
                className="h-7 px-3 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] font-mono-tabular font-semibold cursor-pointer"
              >
                {darkMode ? 'Dark Mode' : 'Light Mode'}
              </button>
            </div>
          </>
        ) : tab === 'sync' ? (
          <>
            <div className="px-4 py-3 flex items-center justify-between gap-4">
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
                <div className="text-[12.5px] font-semibold">QUIC Stream Concurrency</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Parallel streams for direct LAN transfers
                </div>
              </div>
              <select
                value={settings.transferEngineMode}
                onChange={(e) => {
                  const mode = e.target.value as 'balanced' | 'medium' | 'max_throughput';
                  const connections = mode === 'medium' ? 16 : mode === 'max_throughput' ? 32 : 8;
                  void updateSettings({
                    transferEngineMode: mode,
                    maxParallelConnections: connections,
                  });
                }}
                className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-[11px] font-mono-tabular font-semibold cursor-pointer"
              >
                <option value="balanced">Recommended (8 streams)</option>
                <option value="medium">Medium (16 streams)</option>
                <option value="max_throughput">High (32 streams)</option>
              </select>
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

            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold">UI Motion</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Smooth interface transitions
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
                onClick={() => void checkForUpdates(true)}
                className="h-7 px-3 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] font-mono-tabular font-semibold inline-flex items-center gap-1.5 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${isChecking ? 'animate-spin' : ''}`} />
                <span>Check updates</span>
              </button>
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
                <div className="text-[12.5px] font-semibold">Uninstall Send2Me</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Cleanly remove application files and tray startup entry
                </div>
              </div>
              {confirmUninstall ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={isUninstalling}
                    onClick={() => void handleUninstall()}
                    className="h-7 px-3 rounded bg-red-600 text-white text-[11px] font-mono-tabular font-bold cursor-pointer"
                  >
                    {isUninstalling ? 'Launching...' : 'Confirm'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmUninstall(false)}
                    className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] font-mono-tabular cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmUninstall(true)}
                  className="h-7 px-3 rounded border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-[11px] font-mono-tabular font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Uninstall</span>
                </button>
              )}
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
    </div>
  );
};
