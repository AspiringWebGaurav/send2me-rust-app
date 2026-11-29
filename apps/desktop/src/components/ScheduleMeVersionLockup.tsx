import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useUpdateStore } from '../stores/useUpdateStore';

const PILL_PAD_X_PX = 10;
const LOCKUP_GAP_PX = 7;

export const ScheduleMeVersionLockup: React.FC = () => {
  const currentVersion = useUpdateStore((state) => state.currentVersion);
  const status = useUpdateStore((state) => state.status);
  const progress = useUpdateStore((state) => state.progress);
  const isChecking = useUpdateStore((state) => state.isChecking);

  const cleanVersion = (currentVersion || '0.0.1').replace(/^v+/i, '');
  const pct = Math.min(100, Math.max(1, Math.round(progress || 0)));

  const otaStageText = (() => {
    if (isChecking || status === 'checking') {
      return 'CHECKING';
    }
    switch (status) {
      case 'up_to_date':
        return 'UP TO DATE';
      case 'available':
        return 'UPDATE AVAILABLE';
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
      case 'error':
        return 'FAILED';
      default:
        return '';
    }
  })();

  const otaStageTone = (() => {
    if (isChecking || status === 'checking') {
      return 'text-emerald-600 dark:text-emerald-400 font-semibold animate-pulse';
    }
    switch (status) {
      case 'up_to_date':
        return 'text-emerald-600 dark:text-emerald-400 font-semibold';
      case 'available':
        return 'text-amber-600 dark:text-amber-400 font-semibold';
      case 'downloading':
        return 'text-emerald-600 dark:text-emerald-400 font-semibold';
      case 'verifying':
        return 'text-indigo-600 dark:text-indigo-400 font-semibold animate-pulse';
      case 'queued':
      case 'waiting_timer':
        return 'text-amber-600 dark:text-amber-400 font-semibold animate-pulse';
      case 'patching':
        return 'text-violet-600 dark:text-violet-400 font-semibold animate-pulse';
      case 'working':
        return 'text-sky-600 dark:text-sky-400 font-semibold animate-pulse';
      case 'restarting':
        return 'text-purple-600 dark:text-purple-400 font-semibold animate-pulse';
      case 'error':
        return 'text-rose-600 dark:text-rose-400 font-semibold';
      default:
        return 'text-zinc-500';
    }
  })();

  const rowWashClass = (() => {
    if (isChecking || status === 'checking') {
      return 'bg-emerald-500/[0.08] opacity-100';
    }
    switch (status) {
      case 'up_to_date':
      case 'downloading':
        return 'bg-emerald-500/[0.10] opacity-100';
      case 'available':
      case 'queued':
      case 'waiting_timer':
        return 'bg-amber-500/[0.10] opacity-100';
      case 'verifying':
        return 'bg-indigo-500/[0.10] opacity-100';
      case 'patching':
        return 'bg-violet-500/[0.10] opacity-100';
      case 'working':
        return 'bg-sky-500/[0.10] opacity-100';
      case 'restarting':
        return 'bg-purple-500/[0.10] opacity-100';
      case 'error':
        return 'bg-rose-500/[0.10] opacity-100';
      default:
        return 'opacity-0';
    }
  })();

  const stagePhaseKey = otaStageText ? (isChecking ? 'checking' : status) : '';

  const activeDlPct =
    status === 'downloading'
      ? pct
      : status === 'verifying' ||
          status === 'patching' ||
          status === 'working' ||
          status === 'restarting'
        ? 100
        : 0;

  const [displayedStage, setDisplayedStage] = useState(otaStageText);
  const [displayedTone, setDisplayedTone] = useState(otaStageTone);
  const [stageVisible, setStageVisible] = useState(Boolean(otaStageText));
  const [dlBarWidth, setDlBarWidth] = useState(activeDlPct);
  const hideTimerRef = useRef<number | null>(null);

  const versionLabelRef = useRef<HTMLSpanElement | null>(null);
  const versionBadgeRef = useRef<HTMLSpanElement | null>(null);
  const stageTextRef = useRef<HTMLSpanElement | null>(null);

  const [layoutMetrics, setLayoutMetrics] = useState({
    idleWidth: 134,
    activeWidth: 134,
    idleBadgeX: 87,
    activeStageX: 54,
  });

  useLayoutEffect(() => {
    const labelEl = versionLabelRef.current;
    const badgeEl = versionBadgeRef.current;
    const stageEl = stageTextRef.current;
    if (!labelEl || !badgeEl) return;

    const measure = () => {
      const lw = labelEl.getBoundingClientRect().width;
      const bw = badgeEl.getBoundingClientRect().width;
      const sw = stageEl ? stageEl.getBoundingClientRect().width : 0;

      if (lw > 0 && bw > 0) {
        const idleWidth = PILL_PAD_X_PX + lw + LOCKUP_GAP_PX + bw + PILL_PAD_X_PX;
        const idleBadgeX = PILL_PAD_X_PX + lw + LOCKUP_GAP_PX;
        const activeStageX = PILL_PAD_X_PX + bw + LOCKUP_GAP_PX;
        const activeWidth =
          sw > 0 ? activeStageX + sw + PILL_PAD_X_PX : idleWidth;

        setLayoutMetrics({
          idleWidth,
          activeWidth,
          idleBadgeX,
          activeStageX,
        });
      }
    };

    measure();
    let disposed = false;
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (!disposed) measure();
      });
    }
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro) {
      ro.observe(labelEl);
      ro.observe(badgeEl);
      if (stageEl) ro.observe(stageEl);
    }
    return () => {
      disposed = true;
      ro?.disconnect();
    };
  }, [cleanVersion, displayedStage, stageVisible]);

  useEffect(() => {
    if (activeDlPct > 0) {
      setDlBarWidth(activeDlPct);
    } else if (status === 'idle' || status === 'up_to_date') {
      setDlBarWidth(0);
    }
  }, [activeDlPct, status]);

  useEffect(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }

    if (otaStageText) {
      setDisplayedStage(otaStageText);
      setDisplayedTone(otaStageTone);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setStageVisible(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        window.cancelAnimationFrame(raf2);
      };
    }

    setStageVisible(false);
    hideTimerRef.current = window.setTimeout(() => {
      setDisplayedStage('');
      hideTimerRef.current = null;
    }, 320);

    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, [otaStageText, otaStageTone, stagePhaseKey]);

  const showShimmer = (isChecking || status === 'checking') && stageVisible;
  const showDlBar =
    status === 'downloading' ||
    status === 'verifying' ||
    status === 'patching' ||
    status === 'working' ||
    status === 'restarting';

  const isStageActive = Boolean(stageVisible && displayedStage);
  const pillWidth = isStageActive ? layoutMetrics.activeWidth : layoutMetrics.idleWidth;

  return (
    <div
      data-testid="scheduleme-version-lockup"
      aria-label={`App version ${cleanVersion}`}
      style={{
        width: `${pillWidth}px`,
        transition: 'width 220ms cubic-bezier(0.22, 1, 0.36, 1)',
      }}
      className="relative h-[25px] rounded overflow-hidden font-mono-tabular text-[10px] tracking-wider select-none pointer-events-none text-zinc-500 dark:text-zinc-400 cursor-default"
    >
      {/* Dynamic Stage Background Wash */}
      <div
        aria-hidden="true"
        className={`absolute inset-0 rounded pointer-events-none transition-opacity duration-300 ease-out will-change-opacity ${rowWashClass}`}
      />

      {/* Ambient Shimmer Sweep during Checking */}
      {showShimmer && (
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none overflow-hidden rounded"
        >
          <div className="h-full w-2/3 animate-shimmer-sweep bg-gradient-to-r from-transparent via-zinc-900/[0.08] dark:via-zinc-300/15 to-transparent" />
        </div>
      )}

      {/* Hardware-Composited Hairline Bottom Progress Bar */}
      <div
        aria-hidden="true"
        className={`ota-progress-track bg-zinc-200/80 dark:bg-zinc-800/80 ${
          showDlBar ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <div
          className={`ota-progress-fill ${
            status === 'downloading' ? 'ota-progress-active' : ''
          } bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-400 dark:from-emerald-500 dark:via-emerald-400 dark:to-teal-300`}
          style={{ transform: `scaleX(${Math.min(100, Math.max(0, dlBarWidth)) / 100})` }}
        />
      </div>

      {/* Left Slot: APP VERSION sits 7px left of V0.0.1 when idle; fades left on stage activation */}
      <span
        ref={versionLabelRef}
        data-testid="version-label"
        style={{
          transform: isStageActive
            ? `translate3d(${PILL_PAD_X_PX - 8}px, 0.5px, 0)`
            : `translate3d(${PILL_PAD_X_PX}px, 0.5px, 0)`,
          transition: isStageActive
            ? 'opacity 120ms ease-in 0ms, transform 160ms ease-in 0ms'
            : 'opacity 180ms ease-out 130ms, transform 220ms cubic-bezier(0.22, 1, 0.36, 1) 110ms',
        }}
        className={`absolute left-0 inset-y-0 z-10 flex items-center text-[10px] uppercase whitespace-nowrap leading-none pointer-events-none will-change-transform ${
          isStageActive ? 'opacity-0' : 'opacity-100'
        }`}
      >
        APP VERSION
      </span>

      {/* Single VX.Y.Z badge: sits 7px right of APP VERSION when idle; glides to left pad when stage appears */}
      <span
        ref={versionBadgeRef}
        data-testid="version-badge"
        style={{
          transform: isStageActive
            ? `translate3d(${PILL_PAD_X_PX}px, 0.5px, 0)`
            : `translate3d(${layoutMetrics.idleBadgeX}px, 0.5px, 0)`,
          transition: isStageActive
            ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1) 0ms, color 180ms ease'
            : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1) 110ms, color 180ms ease',
        }}
        className="absolute left-0 inset-y-0 z-10 flex items-center uppercase text-[10px] tracking-wider leading-none font-mono-tabular whitespace-nowrap will-change-transform font-medium text-zinc-500 dark:text-zinc-400"
      >
        V{cleanVersion}
      </span>

      {/* Right Stage Slot: exact same 10px cap baseline & vertical center line as V0.0.1 */}
      {displayedStage ? (
        <span
          ref={stageTextRef}
          data-testid="version-stage"
          style={{
            left: `${layoutMetrics.activeStageX}px`,
            transform: isStageActive ? 'translate3d(0, 0.5px, 0)' : 'translate3d(6px, 0.5px, 0)',
            transition: isStageActive
              ? 'opacity 140ms ease-out 120ms, transform 140ms ease-out 120ms'
              : 'opacity 100ms ease-in 0ms, transform 100ms ease-in 0ms',
          }}
          className={`absolute inset-y-0 z-10 flex items-center text-[10px] font-semibold uppercase font-mono-tabular tracking-wider leading-none whitespace-nowrap pointer-events-none ${displayedTone} ${
            isStageActive ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {displayedStage}
        </span>
      ) : null}
    </div>
  );
};
