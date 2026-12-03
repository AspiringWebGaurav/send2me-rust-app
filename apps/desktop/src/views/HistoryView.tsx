import React, { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Clock,
  FolderOpen,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useHistoryStore } from '../stores/useHistoryStore';
import { useNavigationStore } from '../stores/useNavigationStore';
import { formatFileSize } from '../utils/formatters';
import { ConfirmModal } from '../components/ConfirmModal';

interface SyncLogRecord {
  op_id: string;
  file_name: string;
  file_size: number;
  direction: string;
  action?: string;
  device_name?: string;
  speed_bps: number;
  duration_ms: number;
  timestamp: number;
}

interface LiveSyncProgress {
  op_id: string;
  file_name: string;
  file_size?: number;
  device_name?: string;
  direction: string;
  progress_percent: number;
  speed_bps: number;
  status: string;
}

const istFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

function formatIst12h(timestampSec: number): string {
  const ms = timestampSec > 1e12 ? timestampSec : timestampSec * 1000;
  return `${istFormatter.format(new Date(ms)).replace(/\b(am|pm)\b/i, (m) => m.toUpperCase())} IST`;
}

export const HistoryView: React.FC = () => {
  const records = useHistoryStore((s) => s.records);
  const clearHistory = useHistoryStore((s) => s.clearHistory);
  const deleteHistoryRecord = useHistoryStore((s) => s.deleteHistoryRecord);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const [filter, setFilter] = useState<'all' | 'outgoing' | 'incoming' | 'sync_log'>('all');
  const [syncLogs, setSyncLogs] = useState<SyncLogRecord[]>([]);
  const [liveSyncMap, setLiveSyncMap] = useState<Record<string, LiveSyncProgress>>({});
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    let active = true;
    const loadSyncLogs = () => {
      void invoke<SyncLogRecord[]>('get_action_history')
        .then((rows) => {
          if (!active || !Array.isArray(rows)) return;
          setSyncLogs((prev) => {
            const seen = new Set(rows.map((r) => r.op_id));
            const merged = [...prev.filter((r) => !seen.has(r.op_id)), ...rows];
            return merged.slice(0, 200);
          });
        })
        .catch(() => {});
    };

    loadSyncLogs();

    const unlistenLogPromise = listen<SyncLogRecord>('sync-log-updated', (event) => {
      if (!active || !event.payload) return;
      setSyncLogs((prev) => {
        if (prev.some((item) => item.op_id === event.payload.op_id)) return prev;
        return [event.payload, ...prev].slice(0, 200);
      });
    });

    const unlistenProgPromise = listen<LiveSyncProgress>('folder_sync_transfer_progress', (event) => {
      if (!active || !event.payload) return;
      const p = event.payload;
      const key = `${p.op_id}:${p.device_name || p.direction}`;
      if (p.status === 'Done' || p.status === 'Cancelled' || p.status === 'Failed') {
        setLiveSyncMap((prev) => {
          if (!(key in prev)) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
        if (p.status === 'Done') loadSyncLogs();
      } else {
        setLiveSyncMap((prev) => ({ ...prev, [key]: p }));
      }
    });

    return () => {
      active = false;
      void unlistenLogPromise.then((unlisten) => unlisten());
      void unlistenProgPromise.then((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    if (filter !== 'sync_log') return;
    void invoke<SyncLogRecord[]>('get_action_history')
      .then((rows) => {
        if (Array.isArray(rows)) setSyncLogs(rows);
      })
      .catch(() => {});
  }, [filter]);

  const visibleRecords = useMemo(() => {
    const base = [...(Array.isArray(records) ? records : [])].reverse();
    if (filter === 'all') return base;
    if (filter === 'sync_log') return [];
    return base.filter((r) => r.direction === filter);
  }, [records, filter]);

  const liveSyncList = useMemo(() => Object.values(liveSyncMap), [liveSyncMap]);
  const isSyncTab = filter === 'sync_log';
  const activeCount = isSyncTab ? syncLogs.length + liveSyncList.length : records.length;

  const handleClear = async () => {
    if (isSyncTab) {
      await invoke('clear_action_history').catch(() => {});
      setSyncLogs([]);
    } else {
      await clearHistory();
    }
    setConfirmClear(false);
  };

  return (
    <div className="h-full flex flex-col px-4 py-3 gap-3 overflow-hidden select-none">
      <div className="flex items-center justify-between shrink-0">
        <div>
          <div className="text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
            {isSyncTab ? 'BONDED FOLDER SYNC' : 'COMPLETED & PAST'}
          </div>
          <h1 className="text-[19px] font-bold tracking-tight text-zinc-950 dark:text-zinc-50 leading-tight">
            {isSyncTab ? 'Sync Log' : 'History'}
            {activeCount > 0 ? ` (${activeCount})` : ''}.
          </h1>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center border border-zinc-200 dark:border-zinc-800 rounded p-0.5 bg-zinc-50 dark:bg-zinc-900 text-[10.5px] font-mono-tabular">
            {(['all', 'outgoing', 'incoming', 'sync_log'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`h-6 px-2 rounded-xs font-semibold uppercase cursor-pointer ${
                  filter === tab
                    ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950'
                    : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {tab === 'all'
                  ? 'All'
                  : tab === 'outgoing'
                  ? 'Sent'
                  : tab === 'incoming'
                  ? 'Received'
                  : 'Sync Log'}
              </button>
            ))}
          </div>

          {activeCount > 0 && (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] font-mono-tabular text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 inline-flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Clear</span>
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/50 divide-y divide-zinc-100 dark:divide-zinc-800/80">
        {isSyncTab ? (
          liveSyncList.length === 0 && syncLogs.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-6">
              <div className="w-10 h-10 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center mb-2.5">
                <RefreshCw className="w-4 h-4 text-zinc-400" />
              </div>
              <div className="text-[13.5px] font-semibold text-zinc-900 dark:text-zinc-100">
                No sync logs yet
              </div>
              <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-1">
                Bonded device folder sync events (pasted, deleted) appear here automatically.
              </p>
            </div>
          ) : (
            <>
              {liveSyncList.map((live) => {
                const isUpload = live.direction === 'Upload';
                const pct = Math.max(0, Math.min(100, Math.round(live.progress_percent || 0)));
                return (
                  <div
                    key={`${live.op_id}:${live.device_name || live.direction}`}
                    data-testid="sync-log-live-row"
                    className="px-3.5 py-2.5 space-y-2 bg-emerald-50/40 dark:bg-emerald-950/15"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-7 h-7 rounded border border-emerald-200 dark:border-emerald-800 bg-white dark:bg-zinc-900 flex items-center justify-center shrink-0">
                          <RefreshCw className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 animate-spin" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                            {live.file_name}
                          </div>
                          <div className="text-[10.5px] font-mono-tabular text-zinc-500 dark:text-zinc-400 truncate">
                            {isUpload ? 'Syncing to ' : 'Syncing from '}
                            {live.device_name || 'Bonded Device'}
                            {live.file_size && live.file_size > 0 ? ` • ${formatFileSize(live.file_size)}` : ''}
                            {live.speed_bps > 0 ? ` • ${formatFileSize(live.speed_bps)}/s` : ''}
                          </div>
                        </div>
                      </div>

                      <span className="px-1.5 py-0.5 rounded border text-[9.5px] font-mono-tabular font-semibold uppercase tracking-wider shrink-0 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800">
                        Syncing {pct}%
                      </span>
                    </div>

                    <div className="w-full h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 transition-[width] duration-150 ease-out"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}

              {syncLogs.map((log) => {
              const actionLabel = (log.action && log.action.trim()) || 'Pasted';
              const actionLower = actionLabel.toLowerCase();
              const isDeleted = actionLower === 'deleted';
              const isRenamed = actionLower === 'renamed';
              const isNoSpace = actionLower === 'no space';
              const isUpload = log.direction === 'Upload';
              const peerName = log.device_name || 'Bonded Device';
              const badgeClass =
                isDeleted || isNoSpace
                  ? 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800'
                  : isRenamed
                  ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800';

              return (
                <div
                  key={log.op_id}
                  className={`px-3.5 py-2.5 flex items-center justify-between gap-3 transition-colors ${
                    isNoSpace
                      ? 'bg-red-50/40 dark:bg-red-950/15 hover:bg-red-50/70 dark:hover:bg-red-950/25'
                      : 'hover:bg-zinc-50/70 dark:hover:bg-zinc-900/80'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 flex items-center justify-center shrink-0">
                      {isDeleted || isNoSpace ? (
                        <Trash2 className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                      ) : isUpload ? (
                        <ArrowUpRight className="w-3.5 h-3.5 text-zinc-700 dark:text-zinc-300" />
                      ) : (
                        <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {log.file_name}
                      </div>
                      <div className="text-[10.5px] font-mono-tabular text-zinc-500 dark:text-zinc-400 truncate">
                        {isNoSpace ? (
                          <span className="text-red-600 dark:text-red-400 font-semibold">
                            {isUpload
                              ? `${peerName} don't have space`
                              : `Your PC don't have space (from ${peerName})`}
                          </span>
                        ) : (
                          <>
                            {isUpload ? 'To ' : 'From '}
                            {peerName}
                          </>
                        )}
                        {log.file_size > 0 ? ` • ${formatFileSize(log.file_size)}` : ''}
                        {' • '}
                        {formatIst12h(log.timestamp)}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {isNoSpace && isUpload && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setSyncLogs((prev) => prev.filter((item) => item.op_id !== log.op_id));
                            void invoke('retry_sync_file', {
                              fileName: log.file_name,
                              opId: log.op_id,
                            }).catch(() => {});
                          }}
                          className="h-6 px-2 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[10px] font-mono-tabular font-semibold text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                        >
                          Retry
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSyncLogs((prev) => prev.filter((item) => item.op_id !== log.op_id));
                            void invoke('delete_sync_file_from_disk', {
                              fileName: log.file_name,
                              opId: log.op_id,
                            }).catch(() => {});
                          }}
                          className="h-6 px-2 rounded border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 text-[10px] font-mono-tabular font-semibold text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/50 cursor-pointer"
                        >
                          Delete from disk
                        </button>
                      </>
                    )}
                    {isNoSpace && !isUpload && (
                      <button
                        type="button"
                        onClick={() => void invoke('open_bonded_sync_folder').catch(() => {})}
                        className="h-6 px-2 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[10px] font-mono-tabular font-semibold text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                      >
                        Open Folder
                      </button>
                    )}
                    <span
                      className={`px-1.5 py-0.5 rounded border text-[9.5px] font-mono-tabular font-semibold uppercase tracking-wider shrink-0 whitespace-nowrap ${badgeClass}`}
                    >
                      {actionLabel}
                    </span>
                  </div>
                </div>
              );
            })}
            </>
          )
        ) : visibleRecords.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-6">
            <div className="w-10 h-10 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center mb-2.5">
              <Clock className="w-4 h-4 text-zinc-400" />
            </div>
            <div className="text-[13.5px] font-semibold text-zinc-900 dark:text-zinc-100">
              No transfer history
            </div>
            <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-1">
              Completed and cancelled transfers automatically appear here.
            </p>
            <button
              type="button"
              onClick={() => setActiveTab('transfer')}
              className="mt-4 h-8 px-3.5 rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[11.5px] font-mono-tabular font-bold inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Send Files</span>
            </button>
          </div>
        ) : (
          visibleRecords.map((rec) => {
            const isSent = rec.direction === 'outgoing';
            const statusClass =
              rec.status === 'completed'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                : rec.status === 'cancelled'
                ? 'bg-zinc-100 text-zinc-500 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700'
                : 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800';

            return (
              <div
                key={rec.id}
                className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-zinc-50/70 dark:hover:bg-zinc-900/80 transition-colors"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 flex items-center justify-center shrink-0">
                    {isSent ? (
                      <ArrowUpRight className="w-3.5 h-3.5 text-zinc-700 dark:text-zinc-300" />
                    ) : (
                      <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                      {rec.fileName}
                    </div>
                    <div className="text-[10.5px] font-mono-tabular text-zinc-500 dark:text-zinc-400 truncate">
                      {isSent ? 'To ' : 'From '}
                      {rec.targetDeviceName} &bull; {formatFileSize(rec.fileSize)} &bull;{' '}
                      {rec.durationSeconds}s &bull; {rec.timestamp}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[9.5px] font-mono-tabular font-semibold uppercase tracking-wider ${statusClass}`}
                  >
                    {rec.status}
                  </span>
                  {rec.status === 'completed' && (
                    <button
                      type="button"
                      onClick={() =>
                        void invoke('open_history_file_location', {
                          filePath: rec.filePath ?? null,
                        }).catch(() => {})
                      }
                      title={
                        rec.direction === 'outgoing'
                          ? 'Open sent file folder'
                          : 'Open received file folder'
                      }
                      className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-700 flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void deleteHistoryRecord(rec.id)}
                    title="Delete from history"
                    className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-700 flex items-center justify-center text-zinc-500 hover:text-red-600 hover:border-red-300 dark:hover:border-red-800 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <ConfirmModal
        isOpen={confirmClear}
        onClose={() => setConfirmClear(false)}
        onConfirm={handleClear}
        tone="danger"
        title={isSyncTab ? 'Clear Sync Log?' : 'Clear Transfer History?'}
        description={`This will permanently remove all ${activeCount} ${isSyncTab ? 'sync log' : 'transfer log'} entries.`}
        confirmLabel="Confirm Clear"
      />
    </div>
  );
};
