import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  Copy,
  FolderOpen,
  Monitor,
  Paperclip,
  Send,
  ShieldAlert,
  Smartphone,
  X,
} from 'lucide-react';
import { useDeviceStore } from '../stores/useDeviceStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useTransferStore } from '../stores/useTransferStore';
import { useNavigationStore } from '../stores/useNavigationStore';
import { useNotificationStore } from '../stores/useNotificationStore';
import { usePeersPolling } from '../hooks/usePeersPolling';
import { sanitizePairingCode } from '../lib/pairing';
import { formatFileSize } from '../utils/formatters';

function basename(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

export const TransferView: React.FC = () => {
  const localDevice = useDeviceStore((s) => s.localDevice);
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const pendingRequests = useTransferStore((s) => s.pendingRequests);
  const respondToRequest = useTransferStore((s) => s.respondToRequest);
  const fetchActiveTransfers = useTransferStore((s) => s.fetchActiveTransfers);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const { peers } = usePeersPolling(3000);

  const ownCode = (localDevice?.pairingCode || '....').toUpperCase();
  const [targetCode, setTargetCode] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [networkOnline, setNetworkOnline] = useState(true);
  const [firewallAllowed, setFirewallAllowed] = useState(true);
  const [customPaths, setCustomPaths] = useState<Record<string, string>>({});

  useEffect(() => {
    invoke<boolean>('get_network_status')
      .then((ok) => setNetworkOnline(Boolean(ok)))
      .catch(() => {});
    invoke<boolean>('check_firewall_permission')
      .then((ok) => setFirewallAllowed(Boolean(ok)))
      .catch(() => {});
  }, []);

  const handlePickFiles = async () => {
    try {
      const picked = await open({
        multiple: true,
        directory: false,
        title: 'Select files to send',
      });
      if (!picked) return;
      const list = Array.isArray(picked) ? picked : [picked];
      setSelectedFiles((prev) => Array.from(new Set([...prev, ...list])));
      setSendError(null);
    } catch {}
  };

  useEffect(() => {
    let cancelled = false;
    let unsub: (() => void) | null = null;
    listen('open-send-picker', () => {
      setActiveTab('transfer');
      void handlePickFiles();
    })
      .then((u) => {
        if (cancelled) u();
        else unsub = u;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (unsub) unsub();
    };
  }, [setActiveTab]);

  const handleCopyOwnCode = () => {
    if (!localDevice?.pairingCode) return;
    navigator.clipboard.writeText(localDevice.pairingCode);
    setCopiedCode(true);
    window.setTimeout(() => setCopiedCode(false), 1600);
  };

  const handleChangeDownloadFolder = async () => {
    if (!settings) return;
    try {
      const folder = await open({
        directory: true,
        multiple: false,
        defaultPath: settings.downloadsFolder,
        title: 'Choose default receive folder',
      });
      if (folder && typeof folder === 'string') {
        await updateSettings({ downloadsFolder: folder });
      }
    } catch {}
  };

  const handlePickCustomSaveFolder = async (reqId: string) => {
    try {
      const folder = await open({
        directory: true,
        multiple: false,
        defaultPath: customPaths[reqId] || settings?.downloadsFolder,
        title: 'Choose save folder for this transfer',
      });
      if (folder && typeof folder === 'string') {
        setCustomPaths((prev) => ({ ...prev, [reqId]: folder }));
      }
    } catch {}
  };

  const isSelfCode =
    targetCode.length === 4 &&
    Boolean(localDevice?.pairingCode) &&
    targetCode === localDevice?.pairingCode?.toUpperCase();

  const matchedPeer = peers.find((p) => p.pairing_code.toUpperCase() === targetCode);

  const handleSend = async () => {
    if (targetCode.length !== 4 || selectedFiles.length === 0 || isSelfCode || isSending) return;
    setIsSending(true);
    setSendError(null);
    try {
      await invoke('start_transfer', {
        targetCode,
        files: selectedFiles,
      });
      setSelectedFiles([]);
      setTargetCode('');
      await fetchActiveTransfers();
      setActiveTab('active');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSendError(msg);
      useNotificationStore.getState().addNotification({
        type: 'error',
        title: 'Transfer failed to start',
        message: msg,
      });
    } finally {
      setIsSending(false);
    }
  };

  const handleAcceptRequest = async (reqId: string) => {
    await respondToRequest(reqId, true, customPaths[reqId]);
    setActiveTab('active');
  };

  const handleRequestFirewall = async () => {
    try {
      const ok = await invoke<boolean>('request_firewall_permission');
      setFirewallAllowed(Boolean(ok));
      if (!ok) {
        await invoke('open_firewall_settings').catch(() => {});
      }
    } catch {
      await invoke('open_firewall_settings').catch(() => {});
    }
  };

  return (
    <div className="h-full flex flex-col px-4 py-3 gap-3 overflow-hidden select-none">
      {/* Page Title */}
      <div className="flex items-center justify-between shrink-0">
        <div>
          <div className="text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
            DIRECT P2P TRANSFER
          </div>
          <h1 className="text-[19px] font-bold tracking-tight text-zinc-950 dark:text-zinc-50 leading-tight">
            Send &amp; Receive.
          </h1>
        </div>

        {!firewallAllowed && (
          <button
            type="button"
            onClick={handleRequestFirewall}
            className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded border border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200 text-[11px] font-mono-tabular font-semibold cursor-pointer"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>Allow Firewall</span>
          </button>
        )}
      </div>

      {/* Top 3-Cell Status Strip (1:1 ScheduleMe Crisp Hairline Layout) */}
      <div className="grid grid-cols-3 gap-2.5 shrink-0">
        <div className="border border-zinc-200 dark:border-zinc-800 rounded-md px-3 py-2 bg-white dark:bg-zinc-900/60 flex items-center justify-between">
          <div>
            <div className="text-[9.5px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
              YOUR CODE
            </div>
            <div className="text-[17px] font-mono font-bold tracking-[0.18em] text-zinc-950 dark:text-zinc-50 leading-tight mt-0.5">
              {ownCode}
            </div>
          </div>
          <button
            type="button"
            onClick={handleCopyOwnCode}
            title="Copy Connect Code"
            className="h-7 px-2 rounded border border-zinc-200 dark:border-zinc-700 text-[10.5px] font-mono-tabular text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 inline-flex items-center gap-1 cursor-pointer"
          >
            {copiedCode ? (
              <>
                <Check className="w-3 h-3 text-emerald-500" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>

        <div className="border border-zinc-200 dark:border-zinc-800 rounded-md px-3 py-2 bg-white dark:bg-zinc-900/60 flex flex-col justify-center">
          <div className="text-[9.5px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
            NETWORK
          </div>
          <div className="flex items-center gap-1.5 mt-1">
            <span
              className={`w-2 h-2 rounded-full ${
                networkOnline ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
            />
            <span className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
              {networkOnline ? 'P2P Ready' : 'Offline'}
            </span>
          </div>
        </div>

        <div className="border border-zinc-200 dark:border-zinc-800 rounded-md px-3 py-2 bg-white dark:bg-zinc-900/60 flex flex-col justify-center min-w-0">
          <div className="text-[9.5px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
            NEARBY LAN ({peers.length})
          </div>
          <div className="flex items-center gap-1 mt-1 overflow-x-auto no-scrollbar">
            {peers.length === 0 ? (
              <span className="text-[11px] font-mono-tabular text-zinc-400 dark:text-zinc-500">
                Scanning...
              </span>
            ) : (
              peers.slice(0, 3).map((peer) => (
                <button
                  key={peer.node_id}
                  type="button"
                  onClick={() => setTargetCode(peer.pairing_code.toUpperCase())}
                  title={`${peer.hostname} (${peer.pairing_code})`}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 hover:border-zinc-900 dark:hover:border-zinc-300 text-[10px] font-mono font-semibold text-zinc-700 dark:text-zinc-200 shrink-0 cursor-pointer"
                >
                  {peer.device_type === 'mobile' ? (
                    <Smartphone className="w-2.5 h-2.5" />
                  ) : (
                    <Monitor className="w-2.5 h-2.5" />
                  )}
                  <span>{peer.pairing_code.toUpperCase()}</span>
                </button>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Main 2-Column Workspace: Send Files | Receive Files */}
      <div className="flex-1 min-h-0 grid grid-cols-2 gap-3">
        {/* LEFT: SENDER PANEL */}
        <section className="border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/60 p-3.5 flex flex-col justify-between min-h-0">
          <div className="space-y-2.5 flex-1 min-h-0 flex flex-col">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <ArrowUpRight className="w-3.5 h-3.5 text-zinc-900 dark:text-zinc-100" />
                <span className="text-[11px] font-mono-tabular font-bold uppercase tracking-wider text-zinc-800 dark:text-zinc-200">
                  Send Files
                </span>
              </div>
              {matchedPeer && (
                <span className="text-[10px] font-mono-tabular px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 truncate max-w-[130px]">
                  {matchedPeer.hostname}
                </span>
              )}
            </div>

            {/* Target Code Row */}
            <div className="flex items-center gap-2">
              <input
                type="text"
                maxLength={4}
                value={targetCode}
                onChange={(e) => {
                  setSendError(null);
                  setTargetCode(sanitizePairingCode(e.target.value));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSend();
                }}
                placeholder="CODE"
                className="w-28 h-9 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-center font-mono text-[15px] font-bold tracking-[0.2em] uppercase text-zinc-950 dark:text-zinc-50 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-900 dark:focus:border-zinc-200"
              />
              <button
                type="button"
                onClick={handlePickFiles}
                className="flex-1 h-9 px-3 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-[12px] font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Paperclip className="w-3.5 h-3.5" />
                <span>
                  {selectedFiles.length > 0
                    ? `Add Files (${selectedFiles.length})`
                    : 'Choose Files'}
                </span>
              </button>
            </div>

            {/* Selected File List */}
            <div className="flex-1 min-h-0 border border-dashed border-zinc-200 dark:border-zinc-800 rounded bg-zinc-50/60 dark:bg-zinc-950/40 p-2 overflow-y-auto">
              {selectedFiles.length === 0 ? (
                <button
                  type="button"
                  onClick={handlePickFiles}
                  className="w-full h-full flex flex-col items-center justify-center text-center cursor-pointer text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 transition-colors"
                >
                  <Paperclip className="w-5 h-5 mb-1.5 opacity-70" />
                  <span className="text-[11.5px] font-medium">
                    Click to select files to send
                  </span>
                  <span className="text-[10px] font-mono-tabular mt-0.5">
                    Enter 4-char peer code above
                  </span>
                </button>
              ) : (
                <div className="space-y-1">
                  {selectedFiles.map((filePath) => (
                    <div
                      key={filePath}
                      className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-white dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 text-[11px]"
                    >
                      <span className="truncate font-medium text-zinc-800 dark:text-zinc-200">
                        {basename(filePath)}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedFiles((prev) => prev.filter((p) => p !== filePath))
                        }
                        className="text-zinc-400 hover:text-red-500 shrink-0 cursor-pointer"
                        aria-label="Remove file"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {isSelfCode && (
              <p className="text-[10.5px] font-mono-tabular text-red-600 dark:text-red-400">
                Cannot send files to your own code.
              </p>
            )}
            {sendError && (
              <p className="text-[10.5px] font-mono-tabular text-red-600 dark:text-red-400 truncate">
                {sendError}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleSend()}
            disabled={
              targetCode.length !== 4 ||
              selectedFiles.length === 0 ||
              isSelfCode ||
              isSending
            }
            className="mt-2.5 w-full h-9 rounded bg-zinc-950 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-[12px] font-mono-tabular font-bold uppercase tracking-wider inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{isSending ? 'Connecting...' : 'Send Files'}</span>
          </button>
        </section>

        {/* RIGHT: GRABBER / RECEIVE PANEL */}
        <section className="border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/60 p-3.5 flex flex-col justify-between min-h-0">
          <div className="space-y-2.5 flex-1 min-h-0 flex flex-col">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span className="text-[11px] font-mono-tabular font-bold uppercase tracking-wider text-zinc-800 dark:text-zinc-200">
                  Receive Files
                </span>
              </div>
              <span className="text-[10px] font-mono-tabular text-zinc-500">
                {settings?.autoAcceptTransfers ? 'AUTO-ACCEPT ON' : 'ASK FIRST'}
              </span>
            </div>

            {pendingRequests.length > 0 ? (
              <div className="flex-1 min-h-0 overflow-y-auto space-y-2">
                {pendingRequests.map((req) => (
                  <div
                    key={req.id}
                    className="border border-zinc-200 dark:border-zinc-700 rounded bg-zinc-50 dark:bg-zinc-950 p-2.5 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[10px] font-mono-tabular uppercase tracking-wider text-emerald-600 dark:text-emerald-400 font-bold">
                          Incoming Request &bull; {req.targetDevice?.name || 'Peer'}
                        </div>
                        <div className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 truncate mt-0.5">
                          {req.fileName}
                        </div>
                        <div className="text-[10.5px] font-mono-tabular text-zinc-500">
                          {formatFileSize(req.fileSize)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handlePickCustomSaveFolder(req.id)}
                        title="Change save folder"
                        className="h-6 px-2 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[10px] font-mono-tabular text-zinc-600 dark:text-zinc-300 shrink-0 cursor-pointer"
                      >
                        Folder
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void respondToRequest(req.id, false)}
                        className="flex-1 h-8 rounded border border-zinc-200 dark:border-zinc-700 text-[11.5px] font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                      >
                        Decline
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleAcceptRequest(req.id)}
                        className="flex-1 h-8 rounded bg-zinc-950 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-[11.5px] font-mono-tabular font-bold uppercase tracking-wider cursor-pointer"
                      >
                        Accept
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex-1 min-h-0 border border-zinc-200/80 dark:border-zinc-800 rounded bg-zinc-50/60 dark:bg-zinc-950/40 p-3 flex flex-col items-center justify-center text-center">
                <div className="w-9 h-9 rounded-full border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 flex items-center justify-center mb-2">
                  <ArrowDownLeft className="w-4 h-4 text-zinc-500" />
                </div>
                <div className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100">
                  Waiting for incoming files
                </div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1 max-w-[210px]">
                  Share code <span className="font-mono font-bold text-zinc-800 dark:text-zinc-200">{ownCode}</span> with another device to grab files here.
                </p>
              </div>
            )}
          </div>

          <div className="mt-2.5 pt-2 border-t border-zinc-100 dark:border-zinc-800/80 flex items-center justify-between gap-2 text-[11px]">
            <span className="text-zinc-500 dark:text-zinc-400 truncate">
              Save to: <span className="font-mono text-zinc-700 dark:text-zinc-300">{settings?.downloadsFolder || 'Downloads'}</span>
            </span>
            <button
              type="button"
              onClick={() => void handleChangeDownloadFolder()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-200 dark:border-zinc-700 text-[10.5px] font-mono-tabular font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 shrink-0 cursor-pointer"
            >
              <FolderOpen className="w-3 h-3" />
              <span>Change</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};
