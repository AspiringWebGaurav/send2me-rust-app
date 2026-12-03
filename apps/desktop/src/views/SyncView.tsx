import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  Activity,
  AlertTriangle,
  Clock,
  Folder,
  Link2,
  Link2Off,
  Loader2,
  Monitor,
  Plus,
  RefreshCw,
  ShieldCheck,
  X,
  Zap,
} from 'lucide-react';
import { useSyncStore } from '../stores/useSyncStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useNavigationStore } from '../stores/useNavigationStore';
import { sanitizePairingCode } from '../lib/pairing';
import { formatFileSize } from '../utils/formatters';
import { ConfirmModal } from '../components/ConfirmModal';

interface LiveSyncTransaction {
  op_id: string;
  file_name: string;
  direction: 'Upload' | 'Download';
  progress_percent: number;
  speed_bps: number;
  status: string;
}

interface TestBridgeResult {
  is_online: boolean;
  latency_ms: number;
  route_type: string;
  folders_healthy: number;
  folders_total: number;
  status_message: string;
  logs: string[];
}

export const SyncView: React.FC = () => {
  const settings = useSettingsStore((s) => s.settings);
  const bondedDevices = useSyncStore((s) => s.bondedDevices);
  const fetchBondedDevices = useSyncStore((s) => s.fetchBondedDevices);
  const removeBondedDevice = useSyncStore((s) => s.removeBondedDevice);
  const openSettingsTab = useNavigationStore((s) => s.openSettingsTab);

  const [subTab, setSubTab] = useState<'devices' | 'activity' | 'queue'>('devices');
  const [showBindBar, setShowBindBar] = useState(false);
  const [bindCode, setBindCode] = useState('');
  const [isBinding, setIsBinding] = useState(false);
  const [bindMessage, setBindMessage] = useState<string | null>(null);
  const [unbindTarget, setUnbindTarget] = useState<{ node_id: string; device_name: string } | null>(null);

  const [transactions, setTransactions] = useState<any[]>([]);
  const [queueRecords, setQueueRecords] = useState<any[]>([]);
  const [liveTransactions, setLiveTransactions] = useState<Record<string, LiveSyncTransaction>>({});

  const [testTarget, setTestTarget] = useState<{ node_id: string; name: string } | null>(null);
  const [isTestingBridge, setIsTestingBridge] = useState(false);
  const [testResult, setTestResult] = useState<TestBridgeResult | null>(null);

  useEffect(() => {
    void fetchBondedDevices();
  }, [fetchBondedDevices]);

  const fetchTransactions = async () => {
    try {
      const logs = await invoke<any[]>('get_action_history');
      setTransactions(Array.isArray(logs) ? [...logs].reverse() : []);
    } catch {}
  };

  const fetchQueue = async () => {
    try {
      const q = await invoke<any[]>('get_sync_queue');
      setQueueRecords(Array.isArray(q) ? q : []);
    } catch {}
  };

  useEffect(() => {
    const unlisten = listen<LiveSyncTransaction>('folder_sync_transfer_progress', (event) => {
      const payload = event.payload;
      if (payload.status === 'Done' || payload.status === 'Cancelled' || payload.status === 'Failed') {
        setLiveTransactions((prev) => {
          const next = { ...prev };
          delete next[payload.op_id];
          return next;
        });
        if (payload.status === 'Done') void fetchTransactions();
      } else {
        setLiveTransactions((prev) => ({ ...prev, [payload.op_id]: payload }));
      }
    });
    return () => {
      unlisten.then((f) => f()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (subTab === 'activity') {
      void fetchTransactions();
    } else if (subTab === 'queue') {
      void fetchQueue();
      const id = window.setInterval(() => {
        if (typeof document === 'undefined' || document.visibilityState === 'visible') {
          void fetchQueue();
        }
      }, 2000);
      return () => window.clearInterval(id);
    }
  }, [subTab]);

  const handleSendBind = async () => {
    if (bindCode.length !== 4 || isBinding) return;
    setIsBinding(true);
    setBindMessage(null);
    try {
      const accepted = await invoke<boolean>('send_bind_request', { targetCode: bindCode });
      if (accepted) {
        setBindCode('');
        setShowBindBar(false);
        await fetchBondedDevices();
      } else {
        setBindMessage('Remote device declined bind request.');
      }
    } catch (e) {
      setBindMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setIsBinding(false);
    }
  };

  const handleTestBridge = async (nodeId: string, name: string) => {
    setTestTarget({ node_id: nodeId, name });
    setIsTestingBridge(true);
    setTestResult(null);
    try {
      const res = await invoke<TestBridgeResult>('test_sync_bridge', { targetNodeId: nodeId });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        is_online: false,
        latency_ms: 0,
        route_type: 'Disconnected',
        folders_healthy: 0,
        folders_total: 0,
        status_message: err instanceof Error ? err.message : String(err),
        logs: [],
      });
    } finally {
      setIsTestingBridge(false);
    }
  };

  if (!settings?.enableFolderSync) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-6 text-center select-none">
        <div className="w-11 h-11 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center mb-3">
          <RefreshCw className="w-5 h-5 text-zinc-400" />
        </div>
        <h2 className="text-[15px] font-bold text-zinc-950 dark:text-zinc-50">
          Folder Sync is Disabled
        </h2>
        <p className="text-[12px] text-zinc-500 dark:text-zinc-400 mt-1 max-w-xs">
          Enable Folder Sync in Settings to mirror folders live between bonded devices.
        </p>
        <button
          type="button"
          onClick={() => openSettingsTab('sync')}
          className="mt-4 h-8 px-4 rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[11.5px] font-mono-tabular font-bold cursor-pointer"
        >
          Enable in Settings
        </button>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col px-4 py-3 gap-3 overflow-hidden select-none">
      <div className="flex items-center justify-between shrink-0">
        <div>
          <div className="text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
            REAL-TIME MIRROR
          </div>
          <h1 className="text-[19px] font-bold tracking-tight text-zinc-950 dark:text-zinc-50 leading-tight">
            Folder Sync.
          </h1>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center border border-zinc-200 dark:border-zinc-800 rounded p-0.5 bg-zinc-50 dark:bg-zinc-900 text-[10.5px] font-mono-tabular">
            {(
              [
                { id: 'devices', label: 'Devices' },
                { id: 'activity', label: `Activity${Object.keys(liveTransactions).length > 0 ? ` (${Object.keys(liveTransactions).length})` : ''}` },
                { id: 'queue', label: `Queue${queueRecords.length > 0 ? ` (${queueRecords.length})` : ''}` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`h-6 px-2.5 rounded-xs font-semibold uppercase cursor-pointer ${
                  subTab === tab.id
                    ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950'
                    : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowBindBar((v) => !v)}
            className="h-7 px-2.5 rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[11px] font-mono-tabular font-bold inline-flex items-center gap-1 cursor-pointer"
          >
            {showBindBar ? <X className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
            <span>{showBindBar ? 'Close' : 'Bind'}</span>
          </button>
        </div>
      </div>

      {showBindBar && (
        <div className="shrink-0 border border-zinc-200 dark:border-zinc-800 rounded-md bg-zinc-50 dark:bg-zinc-900/70 p-2.5 flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <Link2 className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
            <div className="relative flex items-center shrink-0">
              <input
                type="text"
                maxLength={4}
                value={bindCode}
                onChange={(e) => {
                  setBindMessage(null);
                  setBindCode(sanitizePairingCode(e.target.value));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSendBind();
                }}
                placeholder="CODE"
                className="w-28 h-8 pl-2.5 pr-6 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-center font-mono text-sm font-bold tracking-[0.2em] uppercase"
              />
              {bindCode.length > 0 && !isBinding && (
                <button
                  type="button"
                  aria-label="Clear code"
                  onClick={() => {
                    setBindCode('');
                    setBindMessage(null);
                  }}
                  className="absolute right-1.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => void handleSendBind()}
              disabled={bindCode.length !== 4 || isBinding}
              className="h-8 px-3 rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[11px] font-mono-tabular font-bold disabled:opacity-40 cursor-pointer shrink-0 whitespace-nowrap"
            >
              {isBinding ? 'Waiting accept...' : 'Send Bind Request'}
            </button>
          </div>
          {bindMessage && (
            <span className="text-[11px] font-mono-tabular text-red-500 leading-snug">{bindMessage}</span>
          )}
        </div>
      )}

      {/* Bridge Diagnostic Card if active */}
      {testTarget && (
        <div className="shrink-0 border border-zinc-200 dark:border-zinc-800 rounded-md bg-zinc-50 dark:bg-zinc-900 p-2.5 flex items-center justify-between gap-3 text-[11px]">
          <div className="flex items-center gap-2 min-w-0">
            {isTestingBridge ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500 shrink-0" />
            ) : (
              <ShieldCheck
                className={`w-3.5 h-3.5 shrink-0 ${
                  testResult?.is_online ? 'text-emerald-500' : 'text-red-500'
                }`}
              />
            )}
            <span className="font-semibold truncate">{testTarget.name}:</span>
            <span className="font-mono-tabular text-zinc-600 dark:text-zinc-400 truncate">
              {isTestingBridge
                ? 'Testing live sync bridge...'
                : `${testResult?.status_message || ''} (${testResult?.latency_ms || 0}ms · ${testResult?.route_type || '-'})`}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setTestTarget(null);
              setTestResult(null);
            }}
            className="text-zinc-400 hover:text-zinc-700 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto space-y-2.5">
        {subTab === 'devices' && (
          bondedDevices.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center border border-zinc-200/80 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/40 p-6">
              <div className="text-[13.5px] font-semibold text-zinc-900 dark:text-zinc-100">
                No bonded sync devices
              </div>
              <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-1">
                Enter another device&apos;s code to sync folders live.
              </p>
              <button
                type="button"
                onClick={() => setShowBindBar(true)}
                className="mt-4 h-8 px-3.5 rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[11.5px] font-mono-tabular font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Bind Device</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {bondedDevices.map((device) => (
                <div
                  key={device.node_id}
                  className="border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/60 p-3 flex flex-col justify-between gap-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800/80 flex items-center justify-center shrink-0">
                        <Monitor className="w-4 h-4 text-zinc-700 dark:text-zinc-300" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-semibold truncate">{device.device_name}</div>
                        <div className="text-[10px] font-mono-tabular uppercase text-zinc-400 inline-flex items-center gap-1.5">
                          <span>{device.os}</span>
                          <span>&bull;</span>
                          <span
                            className={`inline-flex items-center gap-1 ${
                              device.is_online ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : ''
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                device.is_online ? 'bg-emerald-500' : 'bg-zinc-400'
                              }`}
                            />
                            {device.is_online ? 'Online' : 'Offline'}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleTestBridge(device.node_id, device.device_name)}
                        title="Test Connection Bridge"
                        className="h-6 px-2 rounded border border-zinc-200 dark:border-zinc-700 text-[10px] font-mono-tabular font-semibold inline-flex items-center gap-1 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                      >
                        <Zap className="w-3 h-3" />
                        <span>Test</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setUnbindTarget({ node_id: device.node_id, device_name: device.device_name })
                        }
                        title="Unbind device"
                        className="h-6 px-2 rounded border border-zinc-200 dark:border-zinc-700 text-[10px] font-mono-tabular font-semibold text-zinc-600 dark:text-zinc-300 inline-flex items-center gap-1 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                      >
                        <Link2Off className="w-3 h-3" />
                        <span>Unbind</span>
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1">
                    {device.sync_folders.length === 0 ? (
                      <div className="text-[11px] font-mono-tabular text-zinc-400 border border-dashed border-zinc-200 dark:border-zinc-800 rounded p-2 text-center">
                        No folders synced
                      </div>
                    ) : (
                      device.sync_folders.map((folder) => (
                        <div
                          key={folder.id}
                          className="flex items-center justify-between px-2 py-1 rounded bg-zinc-50 dark:bg-zinc-950 border border-zinc-200/70 dark:border-zinc-800 text-[11px]"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Folder className="w-3 h-3 text-zinc-500 shrink-0" />
                            <span className="truncate font-mono">{folder.path}</span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 ml-2">
                            <span className="text-[9.5px] font-mono-tabular uppercase font-semibold text-zinc-500">
                              {folder.status}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                void invoke('open_sync_folder', { path: folder.path }).catch(() => {})
                              }
                              title="Open sync folder"
                              className="px-1.5 py-0.5 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[9.5px] font-mono-tabular text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                            >
                              Open
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ))}
            </div>
          )
        )}

        {subTab === 'activity' && (
          <div className="border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/50 divide-y divide-zinc-100 dark:divide-zinc-800/80">
            {Object.values(liveTransactions).map((tx) => (
              <div key={tx.op_id} className="p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-semibold truncate min-w-0 flex-1">{tx.file_name}</span>
                  <span className="font-mono-tabular text-[10.5px] text-emerald-600 font-semibold shrink-0 whitespace-nowrap">
                    {tx.direction} &bull; {tx.progress_percent.toFixed(0)}%
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full bg-zinc-900 dark:bg-zinc-100 transition-all"
                    style={{ width: `${Math.min(100, Math.round(tx.progress_percent))}%` }}
                  />
                </div>
              </div>
            ))}
            {transactions.length === 0 && Object.keys(liveTransactions).length === 0 ? (
              <div className="p-8 text-center text-[12px] text-zinc-400">No sync activity yet.</div>
            ) : (
              transactions.map((tx, idx) => (
                <div key={idx} className="px-3 py-2 flex items-center justify-between gap-2 text-[11.5px]">
                  <div className="flex items-center gap-2 min-w-0">
                    <Activity className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    <span className="font-medium truncate">{tx.file_name}</span>
                  </div>
                  <div className="font-mono-tabular text-[10.5px] text-zinc-500 shrink-0">
                    {tx.direction} &bull; {formatFileSize(Number(tx.file_size || 0))} &bull;{' '}
                    {tx.duration_ms}ms
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {subTab === 'queue' && (
          <div className="border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/50 divide-y divide-zinc-100 dark:divide-zinc-800/80">
            {queueRecords.length === 0 ? (
              <div className="p-8 text-center flex flex-col items-center text-[12px] text-zinc-400">
                <Clock className="w-4 h-4 mb-1.5 opacity-60" />
                <span>Sync queue is empty.</span>
              </div>
            ) : (
              queueRecords.map((item, idx) => (
                <div key={item.op_id || idx} className="px-3 py-2 flex items-center justify-between gap-2 text-[11.5px]">
                  <div className="flex items-center gap-2 min-w-0">
                    {item.status === 'Failed' ? (
                      <AlertTriangle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                    ) : (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-400 shrink-0" />
                    )}
                    <span className="truncate font-medium">{item.relative_path || item.op_id}</span>
                  </div>
                  <span className="font-mono-tabular text-[10px] uppercase font-semibold text-zinc-500 shrink-0">
                    {item.status} ({item.intent})
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
      <ConfirmModal
        isOpen={Boolean(unbindTarget)}
        onClose={() => setUnbindTarget(null)}
        onConfirm={() => {
          if (unbindTarget) {
            void removeBondedDevice(unbindTarget.node_id);
          }
          setUnbindTarget(null);
        }}
        tone="danger"
        title={`Unbind ${unbindTarget?.device_name || 'Device'}?`}
        description={`Folder sync with ${unbindTarget?.device_name || 'this device'} will stop on both PCs, while your local files stay safe. To sync again later, you will need to bind again using its 4-digit code.`}
        confirmLabel="Unbind Device"
      />
    </div>
  );
};
