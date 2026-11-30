import React from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Pause,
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

function statusBadge(status: Transfer['status']): { label: string; className: string } {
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
        label: status === 'waiting' ? 'Waiting accept' : 'Connecting',
        className: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
      };
    case 'paused':
      return {
        label: 'Paused',
        className: 'bg-zinc-100 text-zinc-700 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:border-zinc-700',
      };
    case 'completed':
      return {
        label: 'Completed',
        className: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
      };
    case 'cancelled':
      return {
        label: 'Cancelled',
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
  const clearCompletedTransfers = useTransferStore((s) => s.clearCompletedTransfers);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const liveCount = activeTransfers.filter(isTransferActive).length;
  const hasFinished = activeTransfers.some((t) => !isTransferActive(t));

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
            const badge = statusBadge(t.status);
            const active = isTransferActive(t);
            const pct = Math.min(100, Math.max(0, Math.round(t.progress || 0)));
            const isSender = t.direction === 'outgoing';

            return (
              <div
                key={t.id}
                className="border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/60 p-3 space-y-2"
              >
                <div className="flex items-start justify-between gap-3">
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
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[12.5px] font-semibold text-zinc-950 dark:text-zinc-50 truncate">
                          {t.fileName}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[9.5px] font-mono-tabular font-semibold uppercase tracking-wider shrink-0 ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </div>
                      <div className="text-[10.5px] font-mono-tabular text-zinc-500 dark:text-zinc-400 mt-0.5">
                        {isSender ? 'Sender -> ' : 'Grabber <- '}
                        <span className="text-zinc-700 dark:text-zinc-300 font-medium">
                          {t.targetDevice?.name || 'Peer'}
                        </span>
                        {' · '}
                        {formatFileSize(t.bytesTransferred)} / {formatFileSize(t.fileSize)}
                        {t.parts && t.parts > 1 ? ` · ${t.parts} streams` : ''}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {active && t.status !== 'finalizing' && (
                      <button
                        type="button"
                        onClick={() => void pauseTransfer(t.id)}
                        title="Pause transfer"
                        className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-700 flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                      >
                        <Pause className="w-3 h-3" />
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
                    ) : t.status === 'completed' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                    ) : null}
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="space-y-1">
                  <div className="w-full h-1.5 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                    <div
                      className={`h-full transition-all duration-200 ${
                        t.status === 'failed'
                          ? 'bg-red-500'
                          : t.status === 'completed'
                          ? 'bg-emerald-500'
                          : 'bg-zinc-900 dark:bg-zinc-100'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] font-mono-tabular text-zinc-500 dark:text-zinc-400">
                    <span>{pct}%</span>
                    <span>
                      {t.speed && t.speed > 0 ? formatBitrate(t.speed) : ''}
                      {t.speed && t.estimatedTimeRemaining ? ' · ' : ''}
                      {t.estimatedTimeRemaining ? formatEta(t.estimatedTimeRemaining) : ''}
                    </span>
                  </div>
                </div>

                {/* Secondary Local Disk Assembly Progress Bar */}
                {t.localStage && t.localStage !== 'done' && (
                  <div className="pt-1 border-t border-zinc-100 dark:border-zinc-800/80 space-y-1">
                    <div className="flex items-center justify-between text-[10px] font-mono-tabular text-indigo-600 dark:text-indigo-400">
                      <span className="uppercase font-semibold">
                        {t.localMessage || `Local ${t.localStage}...`}
                      </span>
                      <span>{Math.round(t.localProgress || 0)}%</span>
                    </div>
                    <div className="w-full h-1 rounded-full bg-indigo-100 dark:bg-indigo-950/60 overflow-hidden">
                      <div
                        className="h-full bg-indigo-500 transition-all duration-150"
                        style={{ width: `${Math.min(100, Math.round(t.localProgress || 0))}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
