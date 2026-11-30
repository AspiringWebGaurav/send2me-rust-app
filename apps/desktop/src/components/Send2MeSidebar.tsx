import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  ChevronLeft,
  HardDrive,
  History,
  MonitorSmartphone,
  Moon,
  RefreshCw,
  Settings,
  Sun,
} from 'lucide-react';
import { useNavigationStore, type AppNavTab } from '../stores/useNavigationStore';
import { useTransferStore } from '../stores/useTransferStore';
import { useUpdateStore } from '../stores/useUpdateStore';
import { useHardwareBanStore } from '../stores/useHardwareBanStore';
import { isTransferActive } from '../lib/transferStatus';

interface Send2MeSidebarProps {
  darkMode: boolean;
  onToggleDarkMode: () => void;
}

const SIDEBAR_STORAGE_KEY = 'send2me_sidebar_collapsed';

export const Send2MeSidebar: React.FC<Send2MeSidebarProps> = ({
  darkMode,
  onToggleDarkMode,
}) => {
  const activeTab = useNavigationStore((s) => s.activeTab);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const activeTransfers = useTransferStore((s) => s.activeTransfers);
  const pendingRequests = useTransferStore((s) => s.pendingRequests);
  const activeCount =
    activeTransfers.filter(isTransferActive).length + pendingRequests.length;

  const isBanned = useHardwareBanStore((s) => s.isBanned);
  const currentVersion = useUpdateStore((s) => s.currentVersion);
  const status = useUpdateStore((s) => s.status);
  const progress = useUpdateStore((s) => s.progress);
  const isChecking = useUpdateStore((s) => s.isChecking);
  const checkForUpdates = useUpdateStore((s) => s.checkForUpdates);

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const effectiveCollapsed = isBanned ? true : collapsed;

  const toggleCollapse = () => {
    if (isBanned) return;
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
      } catch {}
      return next;
    });
  };

  useEffect(() => {
    const handleRestore = (ev: Event) => {
      const custom = ev as CustomEvent<{ sidebarCollapsed?: boolean }>;
      if (typeof custom.detail?.sidebarCollapsed === 'boolean') {
        setCollapsed(custom.detail.sidebarCollapsed);
      }
    };
    window.addEventListener('send2me-restore-ui-settings', handleRestore);
    return () => window.removeEventListener('send2me-restore-ui-settings', handleRestore);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleCollapse();
      } else if (e.key === 'F8') {
        e.preventDefault();
        toggleCollapse();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isBanned]);

  const [themePulse, setThemePulse] = useState<'sun' | 'moon' | null>(null);

  const handleToggleTheme = () => {
    setThemePulse(!darkMode ? 'moon' : 'sun');
    window.setTimeout(() => setThemePulse(null), 500);
    onToggleDarkMode();
  };

  const cleanVer = (currentVersion || '0.0.1').replace(/^v+/i, '');
  const pct = Math.min(100, Math.max(1, Math.round(progress || 0)));

  const otaStageText = (() => {
    switch (status) {
      case 'checking':
        return 'CHECKING';
      case 'available':
        return 'UPDATE AVAILABLE';
      case 'up_to_date':
        return 'UP TO DATE';
      case 'error':
        return 'FAILED';
      case 'downloading':
        return `DOWNLOADING (${pct}%)`;
      case 'verifying':
        return 'VERIFYING';
      case 'queued':
      case 'waiting_timer':
        return 'QUEUED';
      case 'patching':
        return 'PATCHING';
      case 'working':
        return 'WORKING';
      case 'restarting':
        return 'RESTARTING';
      default:
        return '';
    }
  })();

  const otaStageTone = (() => {
    switch (status) {
      case 'checking':
        return darkMode
          ? 'text-zinc-300 font-semibold animate-pulse'
          : 'text-zinc-600 font-semibold animate-pulse';
      case 'error':
        return darkMode ? 'text-rose-400 font-semibold' : 'text-rose-600 font-semibold';
      case 'queued':
      case 'waiting_timer':
        return darkMode ? 'text-amber-400 font-semibold' : 'text-amber-600 font-semibold';
      case 'verifying':
        return darkMode
          ? 'text-indigo-400 font-semibold animate-pulse'
          : 'text-indigo-600 font-semibold animate-pulse';
      case 'patching':
        return darkMode
          ? 'text-violet-400 font-semibold animate-pulse'
          : 'text-violet-600 font-semibold animate-pulse';
      case 'working':
        return darkMode
          ? 'text-sky-400 font-semibold animate-pulse'
          : 'text-sky-600 font-semibold animate-pulse';
      case 'restarting':
        return darkMode
          ? 'text-purple-400 font-semibold animate-pulse'
          : 'text-purple-600 font-semibold animate-pulse';
      default:
        return darkMode ? 'text-emerald-400 font-semibold' : 'text-emerald-600 font-semibold';
    }
  })();

  const dlBarWidth =
    status === 'downloading'
      ? pct
      : status === 'verifying' ||
        status === 'patching' ||
        status === 'working' ||
        status === 'restarting'
      ? 100
      : 0;

  const navItems: Array<{
    id: AppNavTab;
    label: string;
    icon: React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
    badge?: number;
  }> = [
    { id: 'transfer', label: 'Transfer', icon: ArrowLeftRight },
    {
      id: 'active',
      label: 'Active',
      icon: Activity,
      badge: activeCount > 0 ? activeCount : undefined,
    },
    { id: 'history', label: 'History', icon: History },
    { id: 'devices', label: 'Devices', icon: MonitorSmartphone },
    { id: 'sync', label: 'Sync', icon: RefreshCw },
    { id: 'drive', label: 'Drive', icon: HardDrive },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  return (
    <aside
      onDoubleClick={(e) => {
        const target = e.target instanceof Element ? e.target : null;
        if (!target || target.closest('button, a, input, [data-sidebar-interactive="true"]')) {
          return;
        }
        e.preventDefault();
        toggleCollapse();
      }}
      className={`h-full border-r flex flex-col justify-between select-none shrink-0 relative z-20 transition-[width,background-color,border-color] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        effectiveCollapsed ? 'w-[64px]' : 'w-[202px]'
      } ${
        darkMode
          ? 'bg-[#09090b] border-zinc-800/80'
          : 'bg-white border-zinc-200'
      }`}
    >
      {/* Floating Collapse Toggle Button on Right Border (1:1 Downex) */}
      <button
        type="button"
        onClick={toggleCollapse}
        disabled={isBanned}
        aria-label={effectiveCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        title={effectiveCollapsed ? 'Expand sidebar (Ctrl+B)' : 'Collapse sidebar (Ctrl+B)'}
        className={`absolute -right-3 top-5 w-6 h-6 rounded-full border flex items-center justify-center shadow-sm z-30 transition-all duration-150 ${
          isBanned
            ? 'opacity-30 cursor-not-allowed pointer-events-none'
            : 'cursor-pointer hover:scale-105'
        } ${
          darkMode
            ? 'bg-zinc-900 border-zinc-700 text-zinc-300 hover:bg-zinc-800 hover:text-white'
            : 'bg-white border-zinc-200 text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900'
        }`}
      >
        <ChevronLeft
          size={12}
          strokeWidth={2.3}
          className={`transition-transform duration-300 ${
            effectiveCollapsed ? 'rotate-180' : 'rotate-0'
          }`}
        />
      </button>

      {/* Primary Navigation */}
      <nav
        className={`flex-1 flex flex-col pt-3 overflow-x-hidden transition-[padding] duration-300 ${
          effectiveCollapsed ? 'px-3 space-y-1' : 'px-2.5 space-y-0.5'
        } ${isBanned ? 'opacity-35 pointer-events-none select-none' : ''}`}
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              disabled={isBanned}
              onClick={() => setActiveTab(item.id)}
              title={effectiveCollapsed ? item.label : undefined}
              className={`group flex items-center text-[12px] font-mono-tabular transition-all duration-150 overflow-hidden cursor-pointer ${
                effectiveCollapsed
                  ? 'w-[40px] h-[36px] pl-[12px] pr-0 rounded-md justify-start'
                  : 'w-full h-[32px] px-2.5 rounded-md justify-between'
              } ${
                isActive
                  ? darkMode
                    ? 'bg-zinc-100 text-zinc-950 font-semibold shadow-2xs'
                    : 'bg-zinc-950 text-white font-semibold shadow-2xs'
                  : darkMode
                  ? 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 font-medium'
                  : 'text-zinc-600 hover:text-zinc-950 hover:bg-zinc-100 font-medium'
              }`}
            >
              <div className="flex items-center min-w-0">
                <Icon
                  size={15}
                  strokeWidth={isActive ? 2.1 : 1.8}
                  className="shrink-0"
                />
                <span
                  className={`truncate whitespace-nowrap overflow-hidden transition-[max-width,opacity,margin] duration-300 ${
                    effectiveCollapsed
                      ? 'max-w-0 opacity-0 ml-0'
                      : 'max-w-[110px] opacity-100 ml-2.5'
                  }`}
                >
                  {item.label}
                </span>
              </div>

              {!effectiveCollapsed && item.badge !== undefined && (
                <span
                  className={`ml-1.5 px-1.5 py-0.5 rounded-full text-[9.5px] font-bold leading-none ${
                    isActive
                      ? darkMode
                        ? 'bg-zinc-900 text-white'
                        : 'bg-white text-zinc-950'
                      : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom Version Stamp + Check Updates + Dark Mode Toggle (1:1 Downex) */}
      <div className={isBanned ? 'opacity-40 pointer-events-none select-none' : ''}>
        <div
          className={`transition-[padding] duration-300 ${
            effectiveCollapsed ? 'px-3 pb-2' : 'px-2.5 pb-2'
          }`}
        >
          <div
            title={
              effectiveCollapsed
                ? otaStageText || `App Version v${cleanVer}`
                : undefined
            }
            className={`relative overflow-hidden rounded-md select-none transition-[height,padding,border-radius] duration-300 ${
              effectiveCollapsed
                ? 'w-[40px] h-[26px] flex items-center justify-center border border-zinc-200/80 dark:border-zinc-800/80'
                : 'w-full h-[38px] px-2.5 flex flex-col justify-center'
            }`}
          >
            {/* Bottom OTA Progress Track */}
            <div
              aria-hidden="true"
              className={`absolute inset-x-0 bottom-0 h-[2px] overflow-hidden pointer-events-none transition-opacity duration-200 ${
                dlBarWidth > 0 ? 'opacity-100' : 'opacity-0'
              } ${darkMode ? 'bg-zinc-800/80' : 'bg-zinc-200/80'}`}
            >
              <div
                className="h-full w-full origin-left transition-transform duration-200 ease-out bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-400"
                style={{
                  transform: `scaleX(${Math.min(100, Math.max(0, dlBarWidth)) / 100})`,
                }}
              />
            </div>

            {effectiveCollapsed ? (
              <span className="font-mono text-[9.5px] font-bold tracking-tight text-zinc-700 dark:text-zinc-300 leading-none">
                {status === 'downloading'
                  ? `${pct}%`
                  : otaStageText === 'UP TO DATE'
                  ? 'OK'
                  : `v${cleanVer}`}
              </span>
            ) : (
              <div className="flex flex-col justify-center gap-0.5 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-mono-tabular uppercase tracking-wider font-semibold text-zinc-500 dark:text-zinc-400 leading-none">
                    APP VERSION
                  </span>
                  <span className="font-mono text-[10.5px] font-bold tracking-tight text-zinc-800 dark:text-zinc-200 leading-none">
                    v{cleanVer}
                  </span>
                </div>
                {otaStageText && (
                  <span
                    className={`text-[9.5px] font-mono-tabular uppercase tracking-wider leading-none truncate ${otaStageTone}`}
                  >
                    {otaStageText}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Bottom Actions Divider */}
        <div
          data-sidebar-interactive="true"
          className={`border-t transition-[padding] duration-300 ${
            darkMode ? 'border-zinc-800/80' : 'border-zinc-200'
          } ${effectiveCollapsed ? 'px-3 py-2 space-y-1' : 'p-2.5 space-y-0.5'}`}
        >
          <button
            type="button"
            disabled={isBanned || isChecking}
            onClick={() => {
              if (!isBanned && !isChecking) {
                void checkForUpdates(true);
              }
            }}
            title={effectiveCollapsed ? 'Check updates' : undefined}
            className={`flex items-center justify-start text-[11px] font-mono-tabular text-left overflow-hidden transition-all duration-150 cursor-pointer ${
              effectiveCollapsed
                ? 'w-[40px] h-[36px] pl-[12px] pr-0 rounded-md'
                : 'w-full h-[30px] pl-2.5 pr-2.5 rounded-md'
            } ${
              isChecking
                ? darkMode
                  ? 'bg-emerald-500/12 text-emerald-300 font-medium'
                  : 'bg-emerald-500/10 text-emerald-700 font-medium'
                : darkMode
                ? 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 font-medium'
                : 'text-zinc-600 hover:text-zinc-950 hover:bg-zinc-100 font-medium'
            }`}
          >
            <RefreshCw
              size={14}
              strokeWidth={1.8}
              className={`shrink-0 ${isChecking ? 'animate-spin text-emerald-500' : ''}`}
            />
            <span
              className={`truncate whitespace-nowrap overflow-hidden transition-[max-width,opacity,margin] duration-300 ${
                effectiveCollapsed
                  ? 'max-w-0 opacity-0 ml-0'
                  : 'max-w-[120px] opacity-100 ml-2.5'
              }`}
            >
              Check updates
            </span>
          </button>

          <button
            type="button"
            disabled={isBanned}
            onClick={handleToggleTheme}
            title={effectiveCollapsed ? (darkMode ? 'Light mode' : 'Dark mode') : undefined}
            className={`flex items-center justify-start text-[11px] font-mono-tabular text-left overflow-hidden transition-all duration-150 cursor-pointer ${
              effectiveCollapsed
                ? 'w-[40px] h-[36px] pl-[12px] pr-0 rounded-md'
                : 'w-full h-[30px] pl-2.5 pr-2.5 rounded-md'
            } ${
              themePulse === 'moon'
                ? 'ring-1 ring-indigo-500/40'
                : themePulse === 'sun'
                ? 'ring-1 ring-amber-500/40'
                : ''
            } ${
              darkMode
                ? 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 font-medium'
                : 'text-zinc-600 hover:text-zinc-950 hover:bg-zinc-100 font-medium'
            }`}
          >
            <div className="relative w-[14px] h-[14px] flex items-center justify-center shrink-0">
              <Sun
                size={14}
                strokeWidth={1.8}
                className={`absolute text-amber-500 transition-all duration-300 ${
                  darkMode ? 'rotate-0 scale-100 opacity-100' : '-rotate-90 scale-50 opacity-0'
                }`}
              />
              <Moon
                size={14}
                strokeWidth={1.8}
                className={`absolute text-zinc-600 transition-all duration-300 ${
                  !darkMode ? 'rotate-0 scale-100 opacity-100' : 'rotate-90 scale-50 opacity-0'
                }`}
              />
            </div>
            <span
              key={darkMode ? 'light' : 'dark'}
              className={`truncate whitespace-nowrap overflow-hidden animate-theme-label transition-[max-width,opacity,margin] duration-300 ${
                effectiveCollapsed
                  ? 'max-w-0 opacity-0 ml-0'
                  : 'max-w-[120px] opacity-100 ml-2.5'
              }`}
            >
              {darkMode ? 'Light mode' : 'Dark mode'}
            </span>
          </button>
        </div>
      </div>
    </aside>
  );
};
