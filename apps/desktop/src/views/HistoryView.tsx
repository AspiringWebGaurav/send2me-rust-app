import React, { useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Clock,
  FolderOpen,
  Plus,
  Trash2,
} from 'lucide-react';
import { useHistoryStore } from '../stores/useHistoryStore';
import { useNavigationStore } from '../stores/useNavigationStore';
import { formatFileSize } from '../utils/formatters';
import { ConfirmModal } from '../components/ConfirmModal';

export const HistoryView: React.FC = () => {
  const records = useHistoryStore((s) => s.records);
  const clearHistory = useHistoryStore((s) => s.clearHistory);
  const deleteHistoryRecord = useHistoryStore((s) => s.deleteHistoryRecord);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const [filter, setFilter] = useState<'all' | 'outgoing' | 'incoming'>('all');
  const [confirmClear, setConfirmClear] = useState(false);

  const visibleRecords = useMemo(() => {
    const base = [...(Array.isArray(records) ? records : [])].reverse();
    if (filter === 'all') return base;
    return base.filter((r) => r.direction === filter);
  }, [records, filter]);

  const handleClear = async () => {
    await clearHistory();
    setConfirmClear(false);
  };

  return (
    <div className="h-full flex flex-col px-4 py-3 gap-3 overflow-hidden select-none">
      <div className="flex items-center justify-between shrink-0">
        <div>
          <div className="text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
            COMPLETED &amp; PAST
          </div>
          <h1 className="text-[19px] font-bold tracking-tight text-zinc-950 dark:text-zinc-50 leading-tight">
            History{records.length > 0 ? ` (${records.length})` : ''}.
          </h1>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center border border-zinc-200 dark:border-zinc-800 rounded p-0.5 bg-zinc-50 dark:bg-zinc-900 text-[10.5px] font-mono-tabular">
            {(['all', 'outgoing', 'incoming'] as const).map((tab) => (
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
                {tab === 'all' ? 'All' : tab === 'outgoing' ? 'Sent' : 'Received'}
              </button>
            ))}
          </div>

          {records.length > 0 && (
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
        {visibleRecords.length === 0 ? (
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
        title="Clear Transfer History?"
        description={`This will permanently remove all ${records.length} transfer log entries.`}
        confirmLabel="Confirm Clear"
      />
    </div>
  );
};
