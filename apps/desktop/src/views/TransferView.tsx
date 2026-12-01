import React, { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowDownLeft,
  Check,
  Copy,
  Download,
  FolderOpen,
  Paperclip,
  Send,
  ShieldAlert,
  Upload,
  X,
} from 'lucide-react';
import { useDeviceStore } from '../stores/useDeviceStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useTransferStore } from '../stores/useTransferStore';
import { useNavigationStore } from '../stores/useNavigationStore';
import { useNotificationStore } from '../stores/useNotificationStore';
import { isTransferActive } from '../lib/transferStatus';
import { sanitizePairingCode } from '../lib/pairing';
import { formatFileSize } from '../utils/formatters';

function basename(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

export const TransferView: React.FC = () => {
  const localDevice = useDeviceStore((s) => s.localDevice);
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const activeTransfers = useTransferStore((s) => s.activeTransfers);
  const pendingRequests = useTransferStore((s) => s.pendingRequests);
  const respondToRequest = useTransferStore((s) => s.respondToRequest);
  const fetchActiveTransfers = useTransferStore((s) => s.fetchActiveTransfers);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);
  const mode = useNavigationStore((s) => s.transferMode);
  const setMode = useNavigationStore((s) => s.setTransferMode);
  const isSendingInFlight = useNavigationStore((s) => s.isSendingInFlight);
  const setIsSendingInFlight = useNavigationStore((s) => s.setIsSendingInFlight);

  const ownCode = (localDevice?.pairingCode || '....').toUpperCase();
  const [targetCode, setTargetCode] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [firewallAllowed, setFirewallAllowed] = useState(true);
  const [customPaths, setCustomPaths] = useState<Record<string, string>>({});
  const [defaultDiskSpace, setDefaultDiskSpace] = useState<{
    availableBytes: number;
    usableBytes: number;
    known: boolean;
  } | null>(null);
  const [customDiskSpace, setCustomDiskSpace] = useState<
    Record<string, { availableBytes: number; usableBytes: number; known: boolean }>
  >({});
  const codeInputRef = useRef<HTMLInputElement>(null);
  const animationsEnabled = settings?.animationsEnabled !== false;

  const hasOutgoingActive = useMemo(
    () =>
      isSending ||
      isSendingInFlight ||
      activeTransfers.some((t) => isTransferActive(t) && t.direction === 'outgoing'),
    [isSending, isSendingInFlight, activeTransfers]
  );

  const hasIncomingActive = useMemo(
    () =>
      pendingRequests.length > 0 ||
      activeTransfers.some((t) => isTransferActive(t) && t.direction === 'incoming'),
    [pendingRequests.length, activeTransfers]
  );

  const isReceiveDisabled = hasOutgoingActive;
  const isSendDisabled = hasIncomingActive && !hasOutgoingActive;

  // Enforce strict role lock: sending locks Receive; receiving locks Send
  useEffect(() => {
    if (hasOutgoingActive && mode !== 'send') {
      setMode('send');
    } else if (hasIncomingActive && !hasOutgoingActive && mode !== 'receive') {
      setMode('receive');
    }
  }, [hasOutgoingActive, hasIncomingActive, mode, setMode]);

  useEffect(() => {
    invoke<boolean>('check_firewall_permission')
      .then((ok) => setFirewallAllowed(Boolean(ok)))
      .catch(() => {});
  }, []);

  const handlePickFiles = async () => {
    if (isSendDisabled || isSending) return;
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
      if (list.length > 0 && targetCode.length !== 4) {
        requestAnimationFrame(() => codeInputRef.current?.focus());
      }
    } catch {}
  };

  useEffect(() => {
    let cancelled = false;
    let unsub: (() => void) | null = null;
    listen('open-send-picker', () => {
      const state = useTransferStore.getState();
      const receivingNow =
        state.pendingRequests.length > 0 ||
        state.activeTransfers.some((t) => isTransferActive(t) && t.direction === 'incoming');
      if (receivingNow) return;
      setActiveTab('transfer');
      setMode('send');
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
  }, [setActiveTab, setMode]);

  useEffect(() => {
    if (mode !== 'receive' && pendingRequests.length === 0) return;
    let cancelled = false;
    invoke<{ availableBytes: number; usableBytes: number; known: boolean }>(
      'get_disk_space_info',
      { path: settings?.downloadsFolder || null }
    )
      .then((info) => {
        if (!cancelled) setDefaultDiskSpace(info);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mode, settings?.downloadsFolder, pendingRequests.length]);

  const handleCopyOwnCode = () => {
    if (!localDevice?.pairingCode) return;
    navigator.clipboard.writeText(localDevice.pairingCode);
    setCopiedCode(true);
    window.setTimeout(() => setCopiedCode(false), 1600);
  };

  const handleChangeDownloadFolder = async () => {
    if (!settings || isReceiveDisabled) return;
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
    if (isReceiveDisabled) return;
    try {
      const folder = await open({
        directory: true,
        multiple: false,
        defaultPath: customPaths[reqId] || settings?.downloadsFolder,
        title: 'Choose save folder for this transfer',
      });
      if (folder && typeof folder === 'string') {
        setCustomPaths((prev) => ({ ...prev, [reqId]: folder }));
        try {
          const info = await invoke<{
            availableBytes: number;
            usableBytes: number;
            known: boolean;
          }>('get_disk_space_info', { path: folder });
          setCustomDiskSpace((prev) => ({ ...prev, [reqId]: info }));
        } catch {}
      }
    } catch {}
  };

  const isSelfCode =
    targetCode.length === 4 &&
    Boolean(localDevice?.pairingCode) &&
    targetCode === localDevice?.pairingCode?.toUpperCase();

  const handleSend = async () => {
    if (
      isSendDisabled ||
      selectedFiles.length === 0 ||
      isSelfCode ||
      isSending
    ) {
      return;
    }
    if (targetCode.length !== 4) {
      setSendError('Enter 4-char receiver code above.');
      codeInputRef.current?.focus();
      return;
    }
    setIsSending(true);
    setIsSendingInFlight(true);
    setSendError(null);
    try {
      await invoke('start_transfer', {
        targetCode,
        files: selectedFiles,
      });
      setSelectedFiles([]);
      setTargetCode('');
      await fetchActiveTransfers();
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
      setIsSendingInFlight(false);
    }
  };

  const handleAcceptRequest = async (reqId: string) => {
    if (isReceiveDisabled) return;
    await respondToRequest(reqId, true, customPaths[reqId]);
    await fetchActiveTransfers();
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

  const panelTransition = animationsEnabled
    ? { duration: 0.11, ease: 'easeOut' as const }
    : { duration: 0 };

  return (
    <div className="h-full flex flex-col px-4 py-3 gap-2.5 overflow-hidden select-none">
      {/* Centered Send / Receive Flip-Flap Toggle (Below Header, Above Code) */}
      <div className="flex items-center justify-center shrink-0">
        <div className="inline-flex items-center p-1 rounded-full border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/90 shadow-2xs shrink-0">
          <button
            type="button"
            disabled={isSendDisabled}
            onClick={() => {
              if (!isSendDisabled) setMode('send');
            }}
            title={isSendDisabled ? 'Disabled while receiving' : 'Send files'}
            className={`relative flex items-center justify-center gap-1.5 h-[24px] px-3.5 text-[11.5px] font-semibold rounded-full transition-colors duration-150 ${
              isSendDisabled
                ? 'opacity-40 cursor-not-allowed text-zinc-400 dark:text-zinc-600'
                : mode === 'send'
                ? 'text-zinc-950 dark:text-zinc-50 cursor-pointer'
                : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer'
            }`}
          >
            {mode === 'send' && (
              <motion.div
                layoutId="send2me-transfer-mode-pill"
                className="absolute inset-0 bg-purple-500/15 dark:bg-purple-500/25 border border-purple-500/40 rounded-full shadow-[0_0_10px_rgba(168,85,247,0.16)]"
                transition={
                  animationsEnabled
                    ? { type: 'spring', stiffness: 700, damping: 38 }
                    : { duration: 0 }
                }
              />
            )}
            <Upload
              className={`w-3.5 h-3.5 relative z-10 ${
                mode === 'send' && !isSendDisabled ? 'text-purple-600 dark:text-purple-400' : ''
              }`}
            />
            <span className="relative z-10 leading-none">Send</span>
          </button>

          <button
            type="button"
            disabled={isReceiveDisabled}
            onClick={() => {
              if (!isReceiveDisabled) setMode('receive');
            }}
            title={isReceiveDisabled ? 'Disabled while sending' : 'Receive files'}
            className={`relative flex items-center justify-center gap-1.5 h-[24px] px-3.5 text-[11.5px] font-semibold rounded-full transition-colors duration-150 ${
              isReceiveDisabled
                ? 'opacity-40 cursor-not-allowed text-zinc-400 dark:text-zinc-600'
                : mode === 'receive'
                ? 'text-zinc-950 dark:text-zinc-50 cursor-pointer'
                : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer'
            }`}
          >
            {mode === 'receive' && (
              <motion.div
                layoutId="send2me-transfer-mode-pill"
                className="absolute inset-0 bg-cyan-500/15 dark:bg-cyan-500/25 border border-cyan-500/40 rounded-full shadow-[0_0_10px_rgba(34,211,238,0.16)]"
                transition={
                  animationsEnabled
                    ? { type: 'spring', stiffness: 700, damping: 38 }
                    : { duration: 0 }
                }
              />
            )}
            <Download
              className={`w-3.5 h-3.5 relative z-10 ${
                mode === 'receive' && !isReceiveDisabled ? 'text-cyan-600 dark:text-cyan-400' : ''
              }`}
            />
            <span className="relative z-10 leading-none">Receive</span>
            {pendingRequests.length > 0 && !isReceiveDisabled && (
              <span className="relative z-10 min-w-[15px] h-[15px] px-1 rounded-full bg-emerald-500 text-white text-[9px] font-mono-tabular font-bold inline-flex items-center justify-center leading-none">
                {pendingRequests.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Clean Top Code Bar */}
      <div className="border border-zinc-200 dark:border-zinc-800 rounded-md px-3.5 py-2 bg-white dark:bg-zinc-900/60 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
            YOUR CODE
          </span>
          <span className="text-[17px] font-mono font-bold tracking-[0.2em] text-zinc-950 dark:text-zinc-50 leading-none">
            {ownCode}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!firewallAllowed && (
            <button
              type="button"
              onClick={handleRequestFirewall}
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded border border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200 text-[10.5px] font-mono-tabular font-semibold cursor-pointer"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>Allow Firewall</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleCopyOwnCode}
            title="Copy Connect Code"
            className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] font-mono-tabular text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 inline-flex items-center gap-1.5 cursor-pointer"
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
      </div>

      {/* Main Single-Frame Flip-Flap Card: Send OR Receive */}
      <div className="relative flex-1 min-h-0">
        <AnimatePresence initial={false}>
          {mode === 'send' ? (
            <motion.section
              key="send"
              initial={animationsEnabled ? { opacity: 0, y: 4 } : false}
              animate={{ opacity: 1, y: 0 }}
              exit={animationsEnabled ? { opacity: 0, y: -4 } : undefined}
              transition={panelTransition}
              aria-disabled={isSendDisabled}
              className={`absolute inset-0 border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/60 p-4 flex flex-col justify-between min-h-0 transition-opacity duration-150 ${
                isSendDisabled ? 'opacity-50 pointer-events-none' : ''
              }`}
            >
              <div className="space-y-3 flex-1 min-h-0 flex flex-col">
                {isSendDisabled && (
                  <div className="px-2.5 py-1.5 rounded border border-amber-300/70 bg-amber-50/80 dark:border-amber-700/50 dark:bg-amber-950/30 text-[10.5px] font-mono-tabular text-amber-800 dark:text-amber-200">
                    Receiving in progress — Send is disabled.
                  </div>
                )}

                {/* Target Code Row */}
                <div className="flex items-center gap-2.5">
                  <input
                    ref={codeInputRef}
                    type="text"
                    maxLength={4}
                    disabled={isSendDisabled || isSending}
                    value={targetCode}
                    onChange={(e) => {
                      setSendError(null);
                      setTargetCode(sanitizePairingCode(e.target.value));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSend();
                    }}
                    placeholder="CODE"
                    className="w-32 h-9 px-3 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-center font-mono text-[15px] font-bold tracking-[0.22em] uppercase text-zinc-950 dark:text-zinc-50 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-900 dark:focus:border-zinc-200 disabled:opacity-50 disabled:cursor-not-allowed"
                  />
                  <button
                    type="button"
                    disabled={isSendDisabled || isSending}
                    onClick={handlePickFiles}
                    className="flex-1 h-9 px-3 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-[12px] font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Paperclip className="w-3.5 h-3.5" />
                    <span>
                      {selectedFiles.length > 0
                        ? `Add Files (${selectedFiles.length})`
                        : 'Choose Files'}
                    </span>
                  </button>
                  {selectedFiles.length > 0 && (
                    <button
                      type="button"
                      disabled={isSendDisabled || isSending}
                      onClick={() => setSelectedFiles([])}
                      title="Clear selected files"
                      className="h-9 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-red-50 hover:text-red-600 hover:border-red-300 dark:hover:bg-red-950/40 dark:hover:border-red-800 text-[11px] font-mono-tabular text-zinc-500 dark:text-zinc-400 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Clear</span>
                    </button>
                  )}
                </div>

                {/* Selected File List */}
                <div className="flex-1 min-h-0 border border-dashed border-zinc-200 dark:border-zinc-800 rounded bg-zinc-50/60 dark:bg-zinc-950/40 p-2.5 overflow-y-auto">
                  {selectedFiles.length === 0 ? (
                    <button
                      type="button"
                      disabled={isSendDisabled || isSending}
                      onClick={handlePickFiles}
                      className="w-full h-full flex flex-col items-center justify-center text-center cursor-pointer text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 transition-colors disabled:cursor-not-allowed"
                    >
                      <div className="w-10 h-10 rounded-xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-center mb-2">
                        <Paperclip className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                      </div>
                      <span className="text-[12.5px] font-semibold text-zinc-700 dark:text-zinc-200">
                        Click to select files to send
                      </span>
                      <span className="text-[10.5px] font-mono-tabular mt-0.5 text-zinc-400 dark:text-zinc-500">
                        Enter 4-char peer code above
                      </span>
                    </button>
                  ) : (
                    <div className="space-y-1.5">
                      {selectedFiles.map((filePath) => (
                        <div
                          key={filePath}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-white dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 text-[11.5px]"
                        >
                          <span className="truncate font-medium text-zinc-800 dark:text-zinc-200">
                            {basename(filePath)}
                          </span>
                          <button
                            type="button"
                            disabled={isSendDisabled || isSending}
                            onClick={() =>
                              setSelectedFiles((prev) => prev.filter((p) => p !== filePath))
                            }
                            className="text-zinc-400 hover:text-red-500 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                            aria-label="Remove file"
                          >
                            <X className="w-3.5 h-3.5" />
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
                  isSendDisabled ||
                  selectedFiles.length === 0 ||
                  isSelfCode ||
                  isSending
                }
                className="mt-3 w-full h-9 rounded bg-zinc-950 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-[12px] font-mono-tabular font-bold uppercase tracking-wider inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{isSending ? 'Connecting...' : 'Send Files'}</span>
              </button>
            </motion.section>
          ) : (
            <motion.section
              key="receive"
              initial={animationsEnabled ? { opacity: 0, y: -4 } : false}
              animate={{ opacity: 1, y: 0 }}
              exit={animationsEnabled ? { opacity: 0, y: 4 } : undefined}
              transition={panelTransition}
              aria-disabled={isReceiveDisabled}
              className={`absolute inset-0 border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/60 p-4 flex flex-col justify-between min-h-0 transition-opacity duration-150 ${
                isReceiveDisabled ? 'opacity-50 pointer-events-none' : ''
              }`}
            >
              <div className="space-y-3 flex-1 min-h-0 flex flex-col">
                {isReceiveDisabled && (
                  <div className="px-2.5 py-1.5 rounded border border-amber-300/70 bg-amber-50/80 dark:border-amber-700/50 dark:bg-amber-950/30 text-[10.5px] font-mono-tabular text-amber-800 dark:text-amber-200">
                    Sending in progress — Receive is disabled.
                  </div>
                )}

                {pendingRequests.length > 0 ? (
                  <div className="flex-1 min-h-0 overflow-y-auto space-y-2">
                    {pendingRequests.map((req) => {
                      const spaceInfo = customDiskSpace[req.id] ?? defaultDiskSpace;
                      const isLowSpace =
                        Boolean(spaceInfo?.known) &&
                        (spaceInfo?.usableBytes ?? 0) < req.fileSize;
                      return (
                      <div
                        key={req.id}
                        className="border border-zinc-200 dark:border-zinc-700 rounded bg-zinc-50 dark:bg-zinc-950 p-3 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[10px] font-mono-tabular uppercase tracking-wider text-emerald-600 dark:text-emerald-400 font-bold">
                              Incoming Request &bull; {req.targetDevice?.name || 'Peer'}
                            </div>
                            <div className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100 truncate mt-0.5">
                              {req.fileName}
                            </div>
                            <div className="text-[11px] font-mono-tabular text-zinc-500">
                              {formatFileSize(req.fileSize)}
                              {spaceInfo?.known
                                ? ` · ${formatFileSize(spaceInfo.availableBytes)} free`
                                : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={isReceiveDisabled}
                              onClick={() => void handlePickCustomSaveFolder(req.id)}
                              title="Change save folder"
                              className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[10.5px] font-mono-tabular text-zinc-600 dark:text-zinc-300 cursor-pointer disabled:cursor-not-allowed"
                            >
                              Folder
                            </button>
                            <button
                              type="button"
                              disabled={isReceiveDisabled}
                              onClick={() => void respondToRequest(req.id, false)}
                              title="Delete request"
                              className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 flex items-center justify-center text-zinc-500 hover:text-red-600 hover:border-red-300 dark:hover:border-red-800 cursor-pointer disabled:cursor-not-allowed"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        {isLowSpace && (
                          <div className="px-2.5 py-1.5 rounded border border-red-300/80 bg-red-50/80 dark:border-red-800/60 dark:bg-red-950/30 text-[10.5px] font-mono-tabular text-red-700 dark:text-red-300">
                            Not enough space ({formatFileSize(spaceInfo?.availableBytes ?? 0)} free) — choose another Folder.
                          </div>
                        )}
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isReceiveDisabled}
                            onClick={() => void respondToRequest(req.id, false)}
                            className="flex-1 h-8 rounded border border-zinc-200 dark:border-zinc-700 text-[11.5px] font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer disabled:cursor-not-allowed"
                          >
                            Decline
                          </button>
                          <button
                            type="button"
                            disabled={isReceiveDisabled || isLowSpace}
                            onClick={() => void handleAcceptRequest(req.id)}
                            className="flex-1 h-8 rounded bg-zinc-950 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-[11.5px] font-mono-tabular font-bold uppercase tracking-wider cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            Accept
                          </button>
                        </div>
                      </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="flex-1 min-h-0 border border-zinc-200/80 dark:border-zinc-800 rounded bg-zinc-50/60 dark:bg-zinc-950/40 p-4 flex flex-col items-center justify-center text-center">
                    <div className="w-10 h-10 rounded-xl border border-cyan-500/20 bg-cyan-500/10 flex items-center justify-center mb-2.5">
                      <ArrowDownLeft className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                    </div>
                    <div className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
                      Waiting for incoming files
                    </div>
                    <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-1 max-w-[280px]">
                      Share code{' '}
                      <span className="font-mono font-bold text-zinc-800 dark:text-zinc-200">
                        {ownCode}
                      </span>{' '}
                      with another device to grab files here.
                    </p>
                  </div>
                )}
              </div>

              <div className="mt-3 pt-2.5 border-t border-zinc-100 dark:border-zinc-800/80 flex items-center justify-between gap-2 text-[11px]">
                <span className="text-zinc-500 dark:text-zinc-400 truncate">
                  Save to:{' '}
                  <span className="font-mono text-zinc-700 dark:text-zinc-300">
                    {settings?.downloadsFolder || 'Downloads'}
                  </span>
                  {defaultDiskSpace?.known && (
                    <span className="font-mono text-zinc-400 dark:text-zinc-500">
                      {' '}
                      ({formatFileSize(defaultDiskSpace.availableBytes)} free)
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  disabled={isReceiveDisabled}
                  onClick={() => void handleChangeDownloadFolder()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-zinc-200 dark:border-zinc-700 text-[10.5px] font-mono-tabular font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                >
                  <FolderOpen className="w-3 h-3" />
                  <span>Change</span>
                </button>
              </div>
            </motion.section>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};
