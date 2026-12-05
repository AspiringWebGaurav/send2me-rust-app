import React, { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Minus, X } from 'lucide-react';
import { useHardwareBanStore } from '../stores/useHardwareBanStore';
import { useTransferStore } from '../stores/useTransferStore';
import { isTransferActive } from '../lib/transferStatus';
import {
  computeMarqueeDurationSec,
  resolveDesktopNoticeAppearance,
  stripDuplicateNoticePrefix,
  useMarqueeNoticeStore,
} from '../stores/useMarqueeNoticeStore';

function formatCountdown(expiresAt: number, now: number): string {
  const diffMs = Math.max(0, expiresAt - now);
  if (diffMs <= 0) return 'expired';
  const totalSec = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSec / 86400);
  const hrs = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (days > 0) return `${days}d ${hrs}h`;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export const Send2MeWindowHeader: React.FC = () => {
  const isBanned = useHardwareBanStore((s) => s.isBanned);
  const isReinstating = useHardwareBanStore((s) => s.isReinstating);
  const notices = useMarqueeNoticeStore((s) => s.notices);
  const noticePulse = useMarqueeNoticeStore((s) => s.noticePulse);
  const pruneExpired = useMarqueeNoticeStore((s) => s.pruneExpired);
  const activeTransfers = useTransferStore((s) => s.activeTransfers);

  const hasActiveTransfers = useMemo(
    () => activeTransfers.some(isTransferActive),
    [activeTransfers]
  );

  const [isCloseHovered, setIsCloseHovered] = useState(false);
  const [isMinimizeHovered, setIsMinimizeHovered] = useState(false);
  const [isMarqueeHovered, setIsMarqueeHovered] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [playback, setPlayback] = useState<{
    currentId: string | null;
    lastIndex: number;
    cycleKey: number;
  }>({ currentId: null, lastIndex: 0, cycleKey: 0 });

  const suppressHoverUntilRef = useRef<number>(0);
  const hasRealPointerMoveRef = useRef<boolean>(false);
  const activeNoticesRef = useRef(notices);
  const lastCompletedCycleRef = useRef<number>(-1);

  const activeNotices = useMemo(() => {
    return [...notices].sort(
      (a, b) => (a.createdAt || 0) - (b.createdAt || 0) || String(a.id).localeCompare(String(b.id))
    );
  }, [notices]);

  activeNoticesRef.current = activeNotices;
  const activePoolKey = activeNotices.map((n) => n.id).join('|');

  useEffect(() => {
    setPlayback((prev) => {
      if (activeNotices.length === 0) {
        return { currentId: null, lastIndex: 0, cycleKey: prev.cycleKey + 1 };
      }
      if (prev.currentId && activeNotices.some((n) => n.id === prev.currentId)) {
        const syncedIdx = activeNotices.findIndex((n) => n.id === prev.currentId);
        return syncedIdx === prev.lastIndex ? prev : { ...prev, lastIndex: syncedIdx };
      }
      return {
        currentId: activeNotices[0].id,
        lastIndex: 0,
        cycleKey: prev.cycleKey + 1,
      };
    });
  }, [activePoolKey]);

  useEffect(() => {
    const needsTick = notices.some((n) => n.expiresAt !== null || n.showCountdown);
    if (!needsTick) return;
    const id = window.setInterval(() => {
      setNowTick(Date.now());
      pruneExpired();
    }, 1000);
    return () => window.clearInterval(id);
  }, [notices, pruneExpired]);

  const handleMarqueeCycleEnd = (expectedCycleKey?: number) => {
    const pool = activeNoticesRef.current;
    if (pool.length === 0) return;

    if (typeof expectedCycleKey === 'number') {
      if (lastCompletedCycleRef.current === expectedCycleKey) return;
      lastCompletedCycleRef.current = expectedCycleKey;
    }

    setPlayback((prev) => {
      if (typeof expectedCycleKey === 'number' && prev.cycleKey !== expectedCycleKey) return prev;
      const prevIdx = prev.currentId ? pool.findIndex((n) => n.id === prev.currentId) : prev.lastIndex;
      const baseIdx = prevIdx >= 0 && prevIdx < pool.length ? prevIdx : 0;
      const nextIdx = (baseIdx + 1) % pool.length;
      return {
        currentId: pool[nextIdx].id,
        lastIndex: nextIdx,
        cycleKey: prev.cycleKey + 1,
      };
    });
  };

  const currentNotice = useMemo(() => {
    if (activeNotices.length === 0) return null;
    if (playback.currentId) {
      const found = activeNotices.find((n) => n.id === playback.currentId);
      if (found) return found;
    }
    const fallbackIdx =
      playback.lastIndex >= 0 && playback.lastIndex < activeNotices.length ? playback.lastIndex : 0;
    return activeNotices[fallbackIdx] || activeNotices[0];
  }, [activeNotices, playback.currentId, playback.lastIndex]);

  const cycleKey = playback.cycleKey;
  const showTitlebarMarquee = !isBanned && !isReinstating && currentNotice !== null;

  useEffect(() => {
    if (!showTitlebarMarquee || !currentNotice || isMarqueeHovered) return;
    const displayText =
      stripDuplicateNoticePrefix(
        currentNotice.text,
        resolveDesktopNoticeAppearance(currentNotice).label,
        currentNotice.tone
      ) || currentNotice.text;
    const durationMs = computeMarqueeDurationSec(displayText, currentNotice.speed) * 1000;
    const activeCycle = cycleKey;
    const watchdog = window.setTimeout(() => {
      handleMarqueeCycleEnd(activeCycle);
    }, durationMs + 1200);
    return () => window.clearTimeout(watchdog);
  }, [showTitlebarMarquee, currentNotice, cycleKey, isMarqueeHovered]);

  useEffect(() => {
    suppressHoverUntilRef.current = Date.now() + 350;
    hasRealPointerMoveRef.current = false;

    const resetAndSuppressHover = () => {
      suppressHoverUntilRef.current = Date.now() + 350;
      hasRealPointerMoveRef.current = false;
      setIsCloseHovered(false);
      setIsMinimizeHovered(false);
      setIsMarqueeHovered(false);
      if (activeNoticesRef.current.length > 0) {
        setPlayback((prev) => ({ ...prev, cycleKey: prev.cycleKey + 1 }));
      }
    };

    const clearHoverOnly = () => {
      hasRealPointerMoveRef.current = false;
      setIsCloseHovered(false);
      setIsMinimizeHovered(false);
      setIsMarqueeHovered(false);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        resetAndSuppressHover();
      } else {
        clearHoverOnly();
      }
    };

    const handlePointerMove = () => {
      if (Date.now() >= suppressHoverUntilRef.current) {
        hasRealPointerMoveRef.current = true;
      }
    };

    let unlistenOpened: (() => void) | null = null;
    let cancelled = false;
    listen('ui-opened', () => resetAndSuppressHover())
      .then((unsub) => {
        if (cancelled) unsub();
        else unlistenOpened = unsub;
      })
      .catch(() => {});

    window.addEventListener('blur', clearHoverOnly);
    window.addEventListener('focus', resetAndSuppressHover);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('mouseleave', clearHoverOnly);
    window.addEventListener('pointermove', handlePointerMove, { passive: true, capture: true });

    return () => {
      cancelled = true;
      if (unlistenOpened) unlistenOpened();
      window.removeEventListener('blur', clearHoverOnly);
      window.removeEventListener('focus', resetAndSuppressHover);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('mouseleave', clearHoverOnly);
      window.removeEventListener('pointermove', handlePointerMove, { capture: true });
    };
  }, []);

  const canActivateHover = () =>
    hasRealPointerMoveRef.current && Date.now() >= suppressHoverUntilRef.current;

  const handleMinimizeToTray = async () => {
    hasRealPointerMoveRef.current = false;
    setIsMinimizeHovered(false);
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    try {
      await invoke('cmd_minimize_to_background');
    } catch {
      try {
        const { getCurrentWebviewWindow } = await import('@tauri-apps/api/webviewWindow');
        await getCurrentWebviewWindow().hide();
      } catch {}
    }
  };

  return (
    <div
      data-tauri-drag-region
      className="relative z-40 flex items-center justify-between h-9 px-3 bg-white/95 dark:bg-zinc-950/95 border-b border-zinc-200/80 dark:border-zinc-800/80 select-none backdrop-blur-md shrink-0 w-full"
    >
      {/* Brand Lockup (1:1 Downex) */}
      <div className="flex items-center gap-2 select-none" data-tauri-drag-region>
        <img
          src="/icon.png"
          alt="Send2Me"
          className="w-4.5 h-4.5 shrink-0 object-contain pointer-events-none"
        />
        <span className="font-extrabold text-[13.5px] tracking-tight text-zinc-900 dark:text-zinc-100 pointer-events-none leading-none">
          send2me
        </span>
        <span className="text-[9.5px] font-bold text-emerald-600 dark:text-emerald-400 tracking-[0.14em] uppercase font-mono pointer-events-none leading-none">
          p2p transfer
        </span>
      </div>

      {/* Live Marquee Capsule (Titlebar reserved exclusively for Marquee) */}
      <div
        className="flex-1 h-full flex items-center justify-center px-3 min-w-0"
        data-tauri-drag-region
      >
        {showTitlebarMarquee && currentNotice && (() => {
          const appearance = resolveDesktopNoticeAppearance(currentNotice);
          const displayText =
            stripDuplicateNoticePrefix(currentNotice.text, appearance.label, currentNotice.tone) ||
            currentNotice.text;
          const countdownText =
            currentNotice.showCountdown && currentNotice.expiresAt !== null
              ? formatCountdown(currentNotice.expiresAt, nowTick)
              : '';
          const durationSec = computeMarqueeDurationSec(displayText, currentNotice.speed).toFixed(1);

          return (
            <div
              title={displayText}
              onMouseEnter={() => setIsMarqueeHovered(true)}
              onMouseLeave={() => setIsMarqueeHovered(false)}
              className={`downex-marquee-group relative h-[24px] w-full max-w-[246px] px-1 rounded-full border overflow-hidden flex items-center transition-all duration-300 ${
                noticePulse ? 'ring-1 ring-emerald-500/20 dark:ring-emerald-400/20' : ''
              } ${appearance.glassClass}`}
            >
              <div className="downex-marquee-track relative w-full h-full flex items-center overflow-hidden">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 left-0 w-8 z-10 bg-gradient-to-r from-white/95 dark:from-zinc-950/95 to-transparent"
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 right-0 w-8 z-10 bg-gradient-to-l from-white/95 dark:from-zinc-950/95 to-transparent"
                />
                <div
                  key={`${currentNotice.id}-${cycleKey}`}
                  onAnimationEnd={() => handleMarqueeCycleEnd(cycleKey)}
                  style={{
                    animationDuration: `${durationSec}s`,
                    animationIterationCount: 1,
                  }}
                  className={`absolute inset-y-0 flex items-center whitespace-nowrap gap-2 font-mono-tabular text-[11.25px] leading-none font-normal tracking-[-0.01em] antialiased text-zinc-800 dark:text-zinc-200 ${
                    currentNotice.direction === 'rtl'
                      ? 'downex-marquee-item-rtl'
                      : 'downex-marquee-item-ltr'
                  }`}
                >
                  <span
                    className={`inline-flex items-center justify-center h-[16px] px-1.5 rounded-full border text-[8.5px] font-semibold uppercase tracking-[0.07em] leading-none shrink-0 ${appearance.badgeClass}`}
                  >
                    {appearance.label}
                  </span>
                  <span className="inline-flex items-center leading-none">{displayText}</span>
                  {countdownText && countdownText !== 'expired' && (
                    <span className="inline-flex items-center font-mono-tabular text-[9.5px] font-normal leading-none opacity-75">
                      ({countdownText})
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
      </div>

      {/* Window Controls */}
      <div className="flex items-center gap-0.5">
        {hasActiveTransfers && (
          <button
            type="button"
            onClick={handleMinimizeToTray}
            onMouseEnter={() => {
              if (canActivateHover()) setIsMinimizeHovered(true);
            }}
            onMouseMove={() => {
              if (canActivateHover() && !isMinimizeHovered) setIsMinimizeHovered(true);
            }}
            onMouseLeave={() => setIsMinimizeHovered(false)}
            title="Minimise to System Tray"
            aria-label="Minimise to System Tray"
            className={`w-8 h-6 flex items-center justify-center rounded-[2px] transition-colors duration-100 cursor-pointer focus:outline-none ${
              isMinimizeHovered
                ? 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100'
                : 'text-zinc-400 dark:text-zinc-500 bg-transparent'
            }`}
          >
            <Minus className="w-3.5 h-3.5 stroke-[2.2]" />
          </button>
        )}
        <button
          type="button"
          onClick={handleMinimizeToTray}
          onMouseEnter={() => {
            if (canActivateHover()) setIsCloseHovered(true);
          }}
          onMouseMove={() => {
            if (canActivateHover() && !isCloseHovered) setIsCloseHovered(true);
          }}
          onMouseLeave={() => setIsCloseHovered(false)}
          title="Close to System Tray"
          aria-label="Close to System Tray"
          className={`w-8 h-6 flex items-center justify-center rounded-[2px] transition-colors duration-100 cursor-pointer focus:outline-none ${
            isCloseHovered
              ? 'bg-[#e81123] text-white'
              : 'text-zinc-400 dark:text-zinc-500 bg-transparent'
          }`}
        >
          <X className="w-3.5 h-3.5 stroke-[2.2]" />
        </button>
      </div>
    </div>
  );
};
