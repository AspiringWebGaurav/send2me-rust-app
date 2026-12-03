import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  ChevronLeft,
  FolderSync,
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
  const isManualCheck = useUpdateStore((s) => s.isManualCheck);
  const isSilentSync = useUpdateStore((s) => s.isSilentSync);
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

  const wasManualClickRef = useRef(false);
  const [showResultStage, setShowResultStage] = useState(false);
  const resultTimerRef = useRef<number | null>(null);
  const isManualAction = Boolean(isManualCheck || wasManualClickRef.current);
  const isChecking = status === 'checking' && !isSilentSync && isManualAction;

  const [themePulse, setThemePulse] = useState<'sun' | 'moon' | null>(null);

  const handleToggleTheme = () => {
    setThemePulse(!darkMode ? 'moon' : 'sun');
    window.setTimeout(() => setThemePulse(null), 500);
    onToggleDarkMode();
  };

  useEffect(() => {
    if (isChecking) {
      if (resultTimerRef.current !== null) {
        window.clearTimeout(resultTimerRef.current);
        resultTimerRef.current = null;
      }
      setShowResultStage(false);
      return;
    }

    const isManual = Boolean(isManualCheck || wasManualClickRef.current);
    if (status === 'up-to-date' && isManual) {
      setShowResultStage(true);
      if (resultTimerRef.current !== null) {
        window.clearTimeout(resultTimerRef.current);
      }
      resultTimerRef.current = window.setTimeout(() => {
        setShowResultStage(false);
        wasManualClickRef.current = false;
        resultTimerRef.current = null;
      }, 4200);
    } else if (status === 'error' && isManual) {
      setShowResultStage(true);
      if (resultTimerRef.current !== null) {
        window.clearTimeout(resultTimerRef.current);
      }
      resultTimerRef.current = window.setTimeout(() => {
        setShowResultStage(false);
        wasManualClickRef.current = false;
        resultTimerRef.current = null;
      }, 4800);
    }
  }, [status, isManualCheck, isChecking]);

  useEffect(() => {
    return () => {
      if (resultTimerRef.current !== null) {
        window.clearTimeout(resultTimerRef.current);
      }
    };
  }, []);

  const cleanVer = (currentVersion || '0.0.1').replace(/^v+/i, '');
  const pct = Math.min(100, Math.max(1, Math.round(progress || 0)));

  const otaStageText = (() => {
    if (isSilentSync) return '';
    switch (status) {
      case 'checking':
        return isManualAction ? 'CHECKING' : '';
      case 'available':
        return 'UPDATE AVAILABLE';
      case 'up-to-date':
        return showResultStage ? 'UP TO DATE' : '';
      case 'error':
        return showResultStage ? 'FAILED' : '';
      case 'downloading':
        return `${pct}%`;
      case 'verifying':
        return 'VERIFYING';
      case 'patching':
        return 'PATCHING';
      case 'working':
        return 'WORKING';
      case 'marquee_update':
        return 'MARQUEE UPDATE';
      case 'marquee_remove':
        return 'MARQUEE REMOVE';
      case 'dispatching':
        return 'DISPATCHING';
      case 'restarting':
        return 'RESTARTING';
      case 'queued':
      case 'waiting_timer':
        return 'QUEUED';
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
      case 'available':
        return darkMode
          ? 'text-emerald-400 font-semibold animate-pulse'
          : 'text-emerald-600 font-semibold animate-pulse';
      case 'waiting_timer':
      case 'queued':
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
      case 'marquee_update':
        return darkMode
          ? 'text-emerald-400 font-semibold animate-pulse'
          : 'text-emerald-600 font-semibold animate-pulse';
      case 'marquee_remove':
        return darkMode
          ? 'text-amber-400 font-semibold animate-pulse'
          : 'text-amber-600 font-semibold animate-pulse';
      case 'dispatching':
        return darkMode
          ? 'text-indigo-400 font-semibold animate-pulse'
          : 'text-indigo-600 font-semibold animate-pulse';
      case 'restarting':
        return darkMode
          ? 'text-purple-400 font-semibold animate-pulse'
          : 'text-purple-600 font-semibold animate-pulse';
      default:
        return darkMode ? 'text-emerald-400 font-semibold' : 'text-emerald-600 font-semibold';
    }
  })();

  const activeDlPct =
    !isSilentSync && status === 'downloading'
      ? pct
      : !isSilentSync &&
        (status === 'verifying' ||
          status === 'patching' ||
          status === 'working' ||
          status === 'marquee_update' ||
          status === 'marquee_remove' ||
          status === 'dispatching' ||
          status === 'restarting')
      ? 100
      : 0;

  const [displayedStage, setDisplayedStage] = useState(otaStageText);
  const [displayedTone, setDisplayedTone] = useState(otaStageTone);
  const [stageVisible, setStageVisible] = useState(Boolean(otaStageText));
  const [dlBarWidth, setDlBarWidth] = useState(activeDlPct);
  const hideTimerRef = useRef<number | null>(null);
  const versionRowRef = useRef<HTMLDivElement>(null);
  const versionBadgeRef = useRef<HTMLSpanElement>(null);
  const [versionSlidePx, setVersionSlidePx] = useState<number>(112);

  useLayoutEffect(() => {
    const measure = () => {
      const rowEl = versionRowRef.current;
      const badgeEl = versionBadgeRef.current;
      if (!rowEl || !badgeEl) return;
      // 12px left padding + 12px right padding = 24px horizontal inset (px-3)
      const rowInnerWidth = Math.max(0, rowEl.clientWidth - 24);
      const badgeWidth = badgeEl.offsetWidth;
      if (rowInnerWidth > 0 && badgeWidth > 0) {
        setVersionSlidePx(Math.max(0, Math.round(rowInnerWidth - badgeWidth)));
      }
    };

    measure();
    if (typeof ResizeObserver === 'undefined' || !versionRowRef.current) return;
    const ro = new ResizeObserver(measure);
    ro.observe(versionRowRef.current);
    if (versionBadgeRef.current) ro.observe(versionBadgeRef.current);
    return () => ro.disconnect();
  }, [cleanVer, effectiveCollapsed]);

  useEffect(() => {
    setDlBarWidth(activeDlPct);
  }, [activeDlPct]);

  useEffect(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }

    if (otaStageText) {
      setDisplayedStage(otaStageText);
      setDisplayedTone(otaStageTone);
      setStageVisible(true);
      return;
    }

    setStageVisible(false);
    hideTimerRef.current = window.setTimeout(() => {
      setDisplayedStage('');
      hideTimerRef.current = null;
    }, 120);

    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, [otaStageText, otaStageTone]);

  const rowWashClass = !otaStageText
    ? 'opacity-0'
    : status === 'error'
    ? `opacity-100 ${darkMode ? 'bg-rose-500/[0.07]' : 'bg-rose-500/[0.06]'}`
    : status === 'waiting_timer' || status === 'queued'
    ? `opacity-100 ${darkMode ? 'bg-amber-500/[0.07]' : 'bg-amber-500/[0.06]'}`
    : status === 'verifying'
    ? `opacity-100 ${darkMode ? 'bg-indigo-500/[0.08]' : 'bg-indigo-500/[0.06]'}`
    : status === 'patching'
    ? `opacity-100 ${darkMode ? 'bg-violet-500/[0.08]' : 'bg-violet-500/[0.06]'}`
    : status === 'working'
    ? `opacity-100 ${darkMode ? 'bg-sky-500/[0.08]' : 'bg-sky-500/[0.06]'}`
    : status === 'marquee_remove'
    ? `opacity-100 ${darkMode ? 'bg-amber-500/[0.07]' : 'bg-amber-500/[0.06]'}`
    : status === 'dispatching'
    ? `opacity-100 ${darkMode ? 'bg-indigo-500/[0.08]' : 'bg-indigo-500/[0.06]'}`
    : status === 'restarting'
    ? `opacity-100 ${darkMode ? 'bg-purple-500/[0.08]' : 'bg-purple-500/[0.06]'}`
    : status === 'checking'
    ? `opacity-100 ${darkMode ? 'bg-zinc-800/35' : 'bg-zinc-200/40'}`
    : `opacity-100 ${darkMode ? 'bg-emerald-500/[0.08]' : 'bg-emerald-500/[0.06]'}`;

  const showShimmer = isChecking && stageVisible;
  const showDlBar =
    !isSilentSync &&
    (status === 'downloading' ||
      status === 'verifying' ||
      status === 'patching' ||
      status === 'working' ||
      status === 'marquee_update' ||
      status === 'marquee_remove' ||
      status === 'dispatching' ||
      status === 'restarting');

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
    { id: 'sync', label: 'Sync', icon: FolderSync },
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
        effectiveCollapsed ? 'w-[54px]' : 'w-[168px]'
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
          effectiveCollapsed ? 'px-2 space-y-1' : 'px-2 space-y-0.5'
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
                  ? 'w-[38px] h-[34px] pl-[11px] pr-0 rounded-md justify-start'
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

      {/* Bottom Version Stamp + Check Updates + Dark Mode Toggle (1:1 ScheduleMe Symmetric) */}
      <div className={`shrink-0 select-none overflow-hidden ${isBanned ? 'opacity-40 pointer-events-none select-none' : ''}`}>
        <div className="relative h-[28px] overflow-hidden">
          {/* Expanded Version Row */}
          <div
            ref={versionRowRef}
            data-testid="sidebar-version"
            data-sidebar-interactive="true"
            aria-label={`App version ${cleanVer}`}
            className={`group absolute inset-0 h-[28px] overflow-hidden px-3 py-1.5 flex items-center justify-between gap-1.5 font-mono-tabular text-[10px] uppercase tracking-wider select-none text-zinc-500 cursor-default transition-opacity duration-200 ${
              effectiveCollapsed ? 'opacity-0 pointer-events-none' : 'opacity-100'
            }`}
          >
            {/* Full-Bleed Dynamic Stage Background Wash */}
            <div
              aria-hidden="true"
              className={`absolute inset-0 pointer-events-none transition-opacity duration-300 ease-out will-change-opacity ${rowWashClass}`}
            />

            {/* Full-Bleed Ambient Shimmer Sweep during Checking */}
            {showShimmer && (
              <div
                aria-hidden="true"
                className="absolute inset-0 pointer-events-none overflow-hidden"
              >
                <div
                  className={`h-full w-2/3 animate-shimmer-sweep ${
                    darkMode
                      ? 'bg-gradient-to-r from-transparent via-zinc-300/12 to-transparent'
                      : 'bg-gradient-to-r from-transparent via-zinc-900/[0.08] to-transparent'
                  }`}
                />
              </div>
            )}

            {/* Hairline Bottom Progress Bar with GPU Composited Transform */}
            <div
              aria-hidden="true"
              className={`ota-progress-track ${showDlBar ? 'opacity-100' : 'opacity-0'} ${
                darkMode ? 'bg-zinc-800/80' : 'bg-zinc-200/80'
              }`}
            >
              <div
                className={`ota-progress-fill ${
                  status === 'downloading' ? 'ota-progress-active' : ''
                } bg-gradient-to-r ${
                  darkMode
                    ? 'from-emerald-500 via-emerald-400 to-teal-300'
                    : 'from-emerald-600 via-emerald-500 to-teal-400'
                }`}
                style={{
                  transform: `scaleX(${Math.min(100, Math.max(0, dlBarWidth)) / 100})`,
                }}
              />
            </div>

            {(() => {
              const isStageActive = Boolean(stageVisible && displayedStage);
              return (
                <>
                  {/* Left Slot: APP VERSION label glides out quickly before vX.Y.Z arrives */}
                  <span
                    data-testid="sidebar-version-label"
                    className={`absolute left-3 inset-y-0 z-10 flex items-center whitespace-nowrap leading-none pointer-events-none transition-[opacity,transform] ${
                      isStageActive
                        ? 'opacity-0 -translate-x-2 duration-[120ms] ease-in delay-0'
                        : 'opacity-100 translate-x-0 duration-[180ms] ease-out delay-[140ms]'
                    }`}
                  >
                    APP VERSION
                  </span>

                  {/* Single vX.Y.Z badge: enters left immediately on active stage; waits for stage fadeout before returning right */}
                  <span
                    ref={versionBadgeRef}
                    data-testid="sidebar-version-badge"
                    style={{
                      transform: isStageActive
                        ? `translate3d(${-versionSlidePx}px, 0, 0)`
                        : 'translate3d(0, 0, 0)',
                      transition: isStageActive
                        ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1) 0ms, color 180ms ease'
                        : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1) 110ms, color 180ms ease',
                    }}
                    className={`absolute right-3 inset-y-0 z-10 flex items-center text-[10px] uppercase tracking-wider leading-none font-mono-tabular whitespace-nowrap will-change-transform ${
                      isStageActive
                        ? darkMode
                          ? 'font-medium text-zinc-400'
                          : 'font-medium text-zinc-600'
                        : 'text-zinc-500'
                    }`}
                  >
                    v{cleanVer}
                  </span>

                  {/* Right Stage Slot: fades in AFTER vX.Y.Z has slid left; fades out completely BEFORE vX.Y.Z returns */}
                  {displayedStage ? (
                    <span
                      data-testid="sidebar-version-stage"
                      className={`absolute right-3 inset-y-0 z-10 inline-flex items-center max-w-[104px] truncate text-[9.5px] uppercase font-mono-tabular tracking-wider leading-none whitespace-nowrap transition-[opacity,transform] ${displayedTone} ${
                        isStageActive
                          ? 'opacity-100 translate-x-0 duration-[140ms] ease-out delay-[120ms]'
                          : 'opacity-0 translate-x-1.5 duration-[100ms] ease-in delay-0 pointer-events-none'
                      }`}
                    >
                      <span className="inline-block font-semibold leading-none truncate">
                        {displayedStage}
                      </span>
                    </span>
                  ) : null}
                </>
              );
            })()}
          </div>

          {/* Collapsed Version Pill */}
          <div
            className={`absolute inset-0 pb-1.5 flex justify-center items-center transition-opacity duration-200 ${
              effectiveCollapsed ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          >
            <div
              data-sidebar-interactive="true"
              title={
                isChecking
                  ? 'Checking for updates...'
                  : otaStageText
                  ? `Update: ${otaStageText}`
                  : `Send2Me v${cleanVer}`
              }
              aria-label={`Send2Me v${cleanVer}`}
              className="group relative w-[42px] h-[22px] mx-auto flex items-center justify-center rounded-md bg-zinc-100 dark:bg-zinc-800/80 border border-zinc-200/90 dark:border-zinc-700/70 shadow-2xs select-none cursor-default overflow-hidden"
            >
              {/* Hairline Progress in Collapsed Mode */}
              <div
                aria-hidden="true"
                className={`ota-progress-track ${showDlBar ? 'opacity-100' : 'opacity-0'} ${
                  darkMode ? 'bg-zinc-800/80' : 'bg-zinc-200/80'
                }`}
              >
                <div
                  className={`ota-progress-fill ${
                    status === 'downloading' ? 'ota-progress-active' : ''
                  } bg-gradient-to-r ${
                    darkMode
                      ? 'from-emerald-500 via-emerald-400 to-teal-300'
                      : 'from-emerald-600 via-emerald-500 to-teal-400'
                  }`}
                  style={{
                    transform: `scaleX(${Math.min(100, Math.max(0, dlBarWidth)) / 100})`,
                  }}
                />
              </div>

              {/* Shimmer Sweep Effect during Checking in Collapsed Mode */}
              {showShimmer && (
                <div
                  aria-hidden="true"
                  className="absolute inset-0 pointer-events-none overflow-hidden rounded-md"
                >
                  <div
                    className={`h-full w-2/3 animate-shimmer-sweep ${
                      darkMode
                        ? 'bg-gradient-to-r from-transparent via-zinc-300/15 to-transparent'
                        : 'bg-gradient-to-r from-transparent via-zinc-900/[0.08] to-transparent'
                    }`}
                  />
                </div>
              )}

              {isChecking ? (
                <span className="font-mono text-[10px] font-bold tracking-tight text-zinc-600 dark:text-zinc-300 leading-none select-none animate-pulse">
                  v{cleanVer}
                </span>
              ) : status === 'available' ? (
                <span className="text-[9px] font-mono font-bold text-emerald-600 dark:text-emerald-400 leading-none animate-pulse">
                  NEW
                </span>
              ) : status === 'downloading' ? (
                <span className="font-mono text-[9.5px] font-bold text-emerald-600 dark:text-emerald-400 animate-pulse leading-none">
                  {pct}%
                </span>
              ) : status === 'patching' || status === 'working' || status === 'restarting' ? (
                <span className="text-[9px] font-mono font-bold text-emerald-600 dark:text-emerald-400 leading-none">
                  UPD
                </span>
              ) : (
                <span className="font-mono text-[10px] font-bold tracking-tight text-zinc-700 dark:text-zinc-300 leading-none select-none">
                  v{cleanVer}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Bottom Actions Divider */}
        <div
          data-sidebar-interactive="true"
          className={`border-t transition-[padding] duration-300 ${
            darkMode ? 'border-zinc-800/80' : 'border-zinc-200'
          } ${effectiveCollapsed ? 'px-2 py-2 space-y-1' : 'p-2 space-y-0.5'}`}
        >
          <button
            type="button"
            disabled={isBanned || isChecking}
            onClick={() => {
              if (!isBanned && !isChecking) {
                wasManualClickRef.current = true;
                void checkForUpdates(false);
              }
            }}
            title={effectiveCollapsed ? 'Check updates' : undefined}
            className={`flex items-center justify-start text-[11px] font-mono-tabular text-left overflow-hidden transition-all duration-150 cursor-pointer ${
              effectiveCollapsed
                ? 'w-[38px] h-[34px] pl-[11px] pr-0 rounded-md'
                : 'w-full h-[30px] pl-2.5 pr-2 rounded-md'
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
                ? 'w-[38px] h-[34px] pl-[11px] pr-0 rounded-md'
                : 'w-full h-[30px] pl-2.5 pr-2 rounded-md'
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
