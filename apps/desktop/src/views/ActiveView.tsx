import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  History,
  Pause,
  Play,
  Plus,
  Trash2,
  X,
  Activity,
} from 'lucide-react';
import { useTransferStore } from '../stores/useTransferStore';
import { useNavigationStore } from '../stores/useNavigationStore';
import { isTransferActive } from '../lib/transferStatus';
import { formatBitrate, formatEta, formatFileSize } from '../utils/formatters';
import type { Transfer } from '../models/transfer';

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

const MarqueeFileName: React.FC<{ name: string }> = ({ name }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [overflowPx, setOverflowPx] = useState(0);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    const measure = () => {
      const c = containerRef.current;
      const t = textRef.current;
      if (!c || !t) return;
      const diff = Math.max(0, Math.ceil(t.scrollWidth - c.clientWidth));
      setOverflowPx(diff);
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (containerRef.current) ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, [name]);

  const durationSec = Math.max(5, Math.min(18, overflowPx / 22 + 3));

  return (
    <div
      ref={containerRef}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      title={name}
      className="min-w-0 flex-1 overflow-hidden"
    >
      <span
        ref={textRef}
        style={
          overflowPx > 2
            ? ({
                '--marquee-shift': `${overflowPx}px`,
                '--marquee-duration': `${durationSec.toFixed(1)}s`,
              } as React.CSSProperties)
            : undefined
        }
        className={`inline-block whitespace-nowrap text-[12.5px] font-semibold text-zinc-950 dark:text-zinc-50 ${
          overflowPx > 2 && hovered ? 'filename-marquee-active' : ''
        }`}
      >
        {name}
      </span>
    </div>
  );
};

function statusBadge(
  status: Transfer['status'],
  direction?: Transfer['direction'],
  cancelReason?: string
): { label: string; className: string } {
  switch (status) {
    case 'sending':
    case 'receiving':
      return {
        label: status === 'sending' ? 'Sending' : 'Receiving',
        className: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
      };
    case 'finalizing':
      return {
        label: 'Finalizing',
        className: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800',
      };
    case 'connecting':
    case 'waiting':
    case 'preparing':
    case 'queued':
      return {
        label: status === 'waiting' ? 'Request Sent' : 'Connecting',
        className: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
      };
    case 'paused':
      return {
        label: direction === 'incoming' ? 'Paused by sender' : 'Paused',
        className: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
      };
    case 'completed':
      return {
        label: 'Completed',
        className: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
      };
    case 'cancelled':
      return {
        label: cancelReason || 'Cancelled',
        className: 'bg-zinc-100 text-zinc-500 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700',
      };
    case 'failed':
      return {
        label: 'Failed',
        className: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800',
      };
  }
}

export const ActiveView: React.FC = () => {
  const activeTransfers = useTransferStore((s) => s.activeTransfers);
  const cancelTransfer = useTransferStore((s) => s.cancelTransfer);
  const pauseTransfer = useTransferStore((s) => s.pauseTransfer);
  const dismissTransfer = useTransferStore((s) => s.dismissTransfer);
  const clearCompletedTransfers = useTransferStore((s) => s.clearCompletedTransfers);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const liveCount = activeTransfers.filter(isTransferActive).length;
  const hasFinished = activeTransfers.some((t) => !isTransferActive(t));
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (liveCount === 0) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [liveCount]);

  return (
    <div className="h-full flex flex-col px-4 py-3 gap-3 overflow-hidden select-none">
      <div className="flex items-center justify-between shrink-0">
        <div>
          <div className="text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
            LIVE TRANSFERS
          </div>
          <h1 className="text-[19px] font-bold tracking-tight text-zinc-950 dark:text-zinc-50 leading-tight">
            Active{liveCount > 0 ? ` (${liveCount})` : ''}.
          </h1>
        </div>

        <div className="flex items-center gap-2">
          {hasFinished && (
            <button
              type="button"
              onClick={() => void clearCompletedTransfers()}
              className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] font-mono-tabular text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 inline-flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Clear Finished</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('transfer')}
            className="h-7 px-3 rounded bg-zinc-950 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-[11px] font-mono-tabular font-bold inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>New Transfer</span>
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5">
        {activeTransfers.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center border border-zinc-200/80 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/40 p-6">
            <div className="w-10 h-10 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center mb-2.5">
              <Activity className="w-4 h-4 text-zinc-400" />
            </div>
            <div className="text-[13.5px] font-semibold text-zinc-900 dark:text-zinc-100">
              No active transfers
            </div>
            <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-1">
              Start sending or accept an incoming request to watch live progress here.
            </p>
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setActiveTab('transfer')}
                className="h-8 px-3.5 rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[11.5px] font-mono-tabular font-bold cursor-pointer"
              >
                Go to Transfer
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('history')}
                className="h-8 px-3.5 rounded border border-zinc-200 dark:border-zinc-700 text-[11.5px] font-mono-tabular font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer"
              >
                View History
              </button>
            </div>
          </div>
        ) : (
          activeTransfers.map((t) => {
            const badge = statusBadge(t.status, t.direction, t.cancelReason);
            const active = isTransferActive(t);
            const pct = Math.min(100, Math.max(0, Math.round(t.progress || 0)));
            const isSender = t.direction === 'outgoing';
            const peerName = t.targetDevice?.name || 'Peer';
            const isLive = t.status === 'sending' || t.status === 'receiving';

            return (
              <div
                key={t.id}
                className="border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/60 p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={`w-7 h-7 rounded flex items-center justify-center shrink-0 border ${
                        isSender
                          ? 'bg-zinc-950 text-white border-zinc-900 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                      }`}
                    >
                      {isSender ? (
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      ) : (
                        <ArrowDownLeft className="w-3.5 h-3.5" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1 flex items-center gap-2">
                      <MarqueeFileName name={t.fileName} />
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[9.5px] font-mono-tabular font-semibold uppercase tracking-wider shrink-0 ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {active && isSender && t.status !== 'finalizing' && (
                      <button
                        type="button"
                        onClick={() => void pauseTransfer(t.id)}
                        title={t.status === 'paused' ? 'Resume transfer' : 'Pause transfer'}
                        className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-700 flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                      >
                        {t.status === 'paused' ? (
                          <Play className="w-3 h-3" />
                        ) : (
                          <Pause className="w-3 h-3" />
                        )}
                      </button>
                    )}
                    {active ? (
                      <button
                        type="button"
                        onClick={() => void cancelTransfer(t.id)}
                        title="Cancel transfer"
                        className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-700 flex items-center justify-center text-zinc-500 hover:text-red-600 hover:border-red-300 dark:hover:border-red-800 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <>
                        {t.status === 'completed' && (
                          <CheckCircle2 className="w-4 h-4 text-emerald-500 mr-0.5" />
                        )}
                        <button
                          type="button"
                          onClick={() => void dismissTransfer(t.id, true)}
                          title="Move to History"
                          className="h-7 px-2 rounded border border-zinc-200 dark:border-zinc-700 flex items-center gap-1 text-[10.5px] font-mono-tabular text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                        >
                          <History className="w-3 h-3" />
                          <span>Move</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void dismissTransfer(t.id, false)}
                          title="Delete from list"
                          className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-700 flex items-center justify-center text-zinc-500 hover:text-red-600 hover:border-red-300 dark:hover:border-red-800 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* 6-Card Symmetric Stats Grid */}
                <div className="grid grid-cols-3 gap-2">
                  <div className="px-2.5 py-1.5 rounded border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[9px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                        File Size
                      </div>
                      <div className="text-[12px] font-mono-tabular font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {formatFileSize(t.fileSize)}
                      </div>
                    </div>
                    <span className="px-1.5 py-0.5 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[9px] font-mono-tabular text-zinc-500 dark:text-zinc-400 shrink-0 uppercase">
                      {t.parts && t.parts > 1 ? `${t.parts}x` : '1x'}
                    </span>
                  </div>

                  <div className="px-2.5 py-1.5 rounded border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[9px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                        {isSender ? 'Sent' : 'Received'}
                      </div>
                      <div className="text-[12px] font-mono-tabular font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {formatFileSize(t.bytesTransferred)}
                      </div>
                    </div>
                    <span className="px-1.5 py-0.5 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[9px] font-mono-tabular font-semibold text-zinc-700 dark:text-zinc-300 shrink-0">
                      {pct}%
                    </span>
                  </div>

                  <div className="px-2.5 py-1.5 rounded border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[9px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                        Remaining
                      </div>
                      <div className="text-[12px] font-mono-tabular font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {t.status === 'completed'
                          ? '0 B'
                          : formatFileSize(Math.max(0, t.fileSize - t.bytesTransferred))}
                      </div>
                    </div>
                    <span className="text-[9px] font-mono-tabular uppercase text-zinc-400 dark:text-zinc-500 shrink-0">
                      Left
                    </span>
                  </div>

                  <div className="px-2.5 py-1.5 rounded border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[9px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                        Transfer Rate
                      </div>
                      <div
                        className={`text-[12px] font-mono-tabular font-semibold truncate ${
                          isLive && t.speed && t.speed > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-zinc-700 dark:text-zinc-300'
                        }`}
                      >
                        {t.status === 'paused'
                          ? 'Paused'
                          : t.speed && t.speed > 0
                          ? formatBitrate(t.speed)
                          : '0 Mbps'}
                      </div>
                    </div>
                    <span className="text-[9px] font-mono-tabular text-zinc-500 dark:text-zinc-400 truncate max-w-[70px]">
                      {isSender ? `-> ${peerName}` : `<- ${peerName}`}
                    </span>
                  </div>

                  <div className="px-2.5 py-1.5 rounded border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[9px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                        Time Left
                      </div>
                      <div className="text-[12px] font-mono-tabular font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {t.status === 'completed'
                          ? 'Done'
                          : t.status === 'paused'
                          ? 'Paused'
                          : t.estimatedTimeRemaining && t.estimatedTimeRemaining > 0
                          ? formatEta(t.estimatedTimeRemaining)
                          : '--'}
                      </div>
                    </div>
                    <span className="text-[9px] font-mono-tabular uppercase text-zinc-500 dark:text-zinc-400 shrink-0">
                      {isLive ? 'Live' : badge.label}
                    </span>
                  </div>

                  <div className="px-2.5 py-1.5 rounded border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[9px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                        Elapsed
                      </div>
                      <div className="text-[12px] font-mono-tabular font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {t.durationMs
                          ? formatElapsed(t.durationMs)
                          : t.startedAtLocal && !['connecting', 'waiting', 'preparing', 'queued'].includes(t.status)
                          ? formatElapsed(nowMs - t.startedAtLocal)
                          : '0s'}
                      </div>
                    </div>
                    <span className="text-[9px] font-mono-tabular uppercase text-zinc-400 dark:text-zinc-500 shrink-0">
                      P2P
                    </span>
                  </div>
                </div>

                {/* Single Animated Progress Bar with Percentage */}
                <div className="w-full h-5 rounded-full bg-zinc-100 dark:bg-zinc-800/90 overflow-hidden relative flex items-center">
                  <div
                    className={`h-full rounded-full relative overflow-hidden transition-[width] duration-300 ease-out ${
                      t.status === 'failed'
                        ? 'bg-red-500'
                        : t.status === 'paused'
                        ? 'bg-amber-500'
                        : t.status === 'completed'
                        ? 'bg-emerald-500'
                        : isLive
                        ? 'bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-400 shadow-[0_0_14px_rgba(16,185,129,0.5)]'
                        : 'bg-zinc-900 dark:bg-zinc-100'
                    }`}
                    style={{ width: `${pct}%` }}
                  >
                    {isLive && pct > 0 && (
                      <div className="absolute inset-0 w-1/2 bg-gradient-to-r from-transparent via-white/40 to-transparent animate-shimmer-sweep pointer-events-none" />
                    )}
                  </div>
                  <div className="absolute inset-0 flex items-center justify-between px-2.5 pointer-events-none text-[10px] font-mono-tabular font-bold">
                    <span
                      className={
                        pct >= 12
                          ? 'text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.45)]'
                          : 'text-zinc-700 dark:text-zinc-200'
                      }
                    >
                      {pct}%
                    </span>
                    <span className="text-zinc-500 dark:text-zinc-400 uppercase tracking-wider text-[9px]">
                      {isLive ? (isSender ? 'Sending' : 'Receiving') : badge.label}
                    </span>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
