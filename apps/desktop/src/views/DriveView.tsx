import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import {
  Check,
  Cloud,
  Download,
  FileIcon,
  Plus,
  Server,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useDriveStore } from '../stores/useDriveStore';
import { useDeviceStore } from '../stores/useDeviceStore';
import { useNotificationStore } from '../stores/useNotificationStore';
import { sanitizePairingCode } from '../lib/pairing';
import { formatFileSize } from '../utils/formatters';

export const DriveView: React.FC = () => {
  const { isOnline, activeGuests, virtualFiles, pendingRequests } = useDriveStore();
  const localDevice = useDeviceStore((s) => s.localDevice);
  const connectCode = localDevice?.pairingCode?.toUpperCase() || '....';

  const [mode, setMode] = useState<'host' | 'guest'>('host');
  const [guestCode, setGuestCode] = useState('');
  const [guestConnecting, setGuestConnecting] = useState(false);
  const [guestConnected, setGuestConnected] = useState(false);
  const [pendingActionMap, setPendingActionMap] = useState<Record<string, 'pending' | 'active'>>({});

  useEffect(() => {
    let cancelled = false;
    let unsub: (() => void) | null = null;

    listen<any>('p2p-drive-event', (event) => {
      const payload = event.payload;
      if (!payload) return;
      if (payload.GuestConnected) {
        useDriveStore.getState().addGuest({
          node_id: payload.GuestConnected.node_id,
          name: payload.GuestConnected.name,
        });
      } else if (payload.GuestDisconnected) {
        useDriveStore.getState().removeGuest(payload.GuestDisconnected.node_id);
        if (guestConnected) {
          setGuestConnected(false);
          useDriveStore.setState({ virtualFiles: [] });
        }
      } else if (payload.RequestReceived) {
        useDriveStore.getState().addRequest({
          id: payload.RequestReceived.request_id,
          request_type: payload.RequestReceived.request_type,
          guest_node_id: payload.RequestReceived.guest_node_id,
          guest_name: 'Guest',
          file_name: payload.RequestReceived.file_name,
          file_size: payload.RequestReceived.file_size,
          timestamp: Date.now(),
        });
      } else if (payload.GuestFilesUpdated) {
        useDriveStore.setState({ virtualFiles: payload.GuestFilesUpdated.files || [] });
      } else if (payload.GuestDownloadDecision || payload.TransferCompleted) {
        setPendingActionMap({});
      }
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
  }, [guestConnected]);

  const notifyError = (title: string, e: unknown) => {
    useNotificationStore.getState().addNotification({
      type: 'error',
      title,
      message: e instanceof Error ? e.message : String(e),
    });
  };

  const handleToggleHost = async () => {
    try {
      if (isOnline) {
        await invoke('close_drive_room');
        useDriveStore.getState().setOnline(false);
      } else {
        await invoke('start_drive_room');
        useDriveStore.getState().setOnline(true);
      }
    } catch (e) {
      notifyError('Drive Room error', e);
    }
  };

  const handleAddFiles = async () => {
    try {
      const selected = await open({ multiple: true, directory: false, title: 'Share files in Drive' });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      for (const path of paths) {
        const meta: any = await invoke('add_virtual_file', { absolutePath: path });
        useDriveStore.getState().addVirtualFile(meta);
      }
    } catch (e) {
      notifyError('Could not add file', e);
    }
  };

  const handleRemoveFile = async (id: string) => {
    try {
      await invoke('remove_virtual_file', { fileId: id });
      useDriveStore.getState().removeVirtualFile(id);
    } catch (e) {
      notifyError('Could not remove file', e);
    }
  };

  const handleApproveRequest = async (id: string) => {
    try {
      await invoke('approve_request', { requestId: id });
      useDriveStore.getState().removeRequest(id);
    } catch (e) {
      notifyError('Approve failed', e);
    }
  };

  const handleDenyRequest = async (id: string) => {
    try {
      await invoke('deny_request', { requestId: id });
      useDriveStore.getState().removeRequest(id);
    } catch (e) {
      notifyError('Deny failed', e);
    }
  };

  const handleKickGuest = async (nodeId: string) => {
    try {
      await invoke('kick_guest', { guestNodeId: nodeId });
      useDriveStore.getState().removeGuest(nodeId);
    } catch (e) {
      notifyError('Kick failed', e);
    }
  };

  const handleJoinGuest = async () => {
    if (guestCode.length !== 4 || guestConnecting) return;
    setGuestConnecting(true);
    try {
      await invoke('join_drive_room', { pairingCode: guestCode });
      setGuestConnected(true);
    } catch (e) {
      notifyError('Failed to join Drive Room', e);
    } finally {
      setGuestConnecting(false);
    }
  };

  const handleRequestDownload = async (fileId: string) => {
    setPendingActionMap((prev) => ({ ...prev, [fileId]: 'pending' }));
    try {
      await invoke('request_download', { fileId });
    } catch (e) {
      setPendingActionMap((prev) => {
        const n = { ...prev };
        delete n[fileId];
        return n;
      });
      notifyError('Download request failed', e);
    }
  };

  const handleRequestUpload = async () => {
    try {
      const selected = await open({ multiple: false, directory: false, title: 'Upload to Host Drive' });
      if (!selected || Array.isArray(selected)) return;
      await invoke('request_upload', { filePath: selected });
      useNotificationStore.getState().addNotification({
        type: 'info',
        title: 'Upload requested',
        message: 'Waiting for host approval.',
      });
    } catch (e) {
      notifyError('Upload request failed', e);
    }
  };

  return (
    <div className="h-full flex flex-col px-4 py-3 gap-3 overflow-hidden select-none">
      <div className="flex items-center justify-between shrink-0">
        <div>
          <div className="text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
            SHARED P2P DRIVE
          </div>
          <h1 className="text-[19px] font-bold tracking-tight text-zinc-950 dark:text-zinc-50 leading-tight">
            Drive.
          </h1>
        </div>

        <div className="flex items-center border border-zinc-200 dark:border-zinc-800 rounded p-0.5 bg-zinc-50 dark:bg-zinc-900 text-[10.5px] font-mono-tabular">
          <button
            type="button"
            onClick={() => setMode('host')}
            className={`h-6 px-3 rounded-xs font-semibold uppercase cursor-pointer ${
              mode === 'host'
                ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950'
                : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            Host Room
          </button>
          <button
            type="button"
            onClick={() => setMode('guest')}
            className={`h-6 px-3 rounded-xs font-semibold uppercase cursor-pointer ${
              mode === 'guest'
                ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950'
                : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            Browse Peer
          </button>
        </div>
      </div>

      {mode === 'host' ? (
        <div className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden">
          <div className="shrink-0 border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/60 px-3.5 py-2.5 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Server className="w-4 h-4 text-zinc-700 dark:text-zinc-300" />
              <div>
                <div className="text-[12px] font-semibold">
                  Room {isOnline ? 'Live' : 'Offline'} &bull;{' '}
                  <span className="font-mono font-bold">{connectCode}</span>
                </div>
                <div className="text-[10.5px] font-mono-tabular text-zinc-500">
                  {activeGuests.length} guests connected &bull; {virtualFiles.length} shared files
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleAddFiles()}
                className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] font-mono-tabular font-semibold inline-flex items-center gap-1 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>Add Files</span>
              </button>
              <button
                type="button"
                onClick={() => void handleToggleHost()}
                className={`h-7 px-3 rounded text-[11px] font-mono-tabular font-bold uppercase cursor-pointer ${
                  isOnline
                    ? 'bg-red-600 text-white hover:bg-red-700'
                    : 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950'
                }`}
              >
                {isOnline ? 'Close Room' : 'Start Room'}
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-0 grid grid-cols-2 gap-2.5">
            <div className="border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/60 p-3 flex flex-col min-h-0">
              <div className="text-[10px] font-mono-tabular uppercase tracking-wider font-bold text-zinc-500 mb-2">
                Shared Files ({virtualFiles.length})
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto space-y-1">
                {virtualFiles.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-[11.5px] text-zinc-400">
                    Click Add Files to share here.
                  </div>
                ) : (
                  virtualFiles.map((file) => (
                    <div
                      key={file.id}
                      className="flex items-center justify-between gap-2 px-2 py-1.5 rounded border border-zinc-200/70 dark:border-zinc-800 text-[11.5px]"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <FileIcon className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                        <span className="truncate font-medium">{file.name}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono-tabular text-[10px] text-zinc-400">
                          {formatFileSize(file.size)}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleRemoveFile(file.id)}
                          className="text-zinc-400 hover:text-red-500 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/60 p-3 flex flex-col min-h-0">
              <div className="text-[10px] font-mono-tabular uppercase tracking-wider font-bold text-zinc-500 mb-2">
                Guests &amp; Requests ({pendingRequests.length})
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto space-y-2">
                {pendingRequests.map((req) => (
                  <div
                    key={req.id}
                    className="p-2 rounded border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 space-y-1.5 text-[11px]"
                  >
                    <div className="font-semibold truncate">
                      {req.request_type}: {req.file_name} ({formatFileSize(req.file_size)})
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleApproveRequest(req.id)}
                        className="flex-1 h-6 rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 font-mono-tabular font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <Check className="w-3 h-3" /> Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDenyRequest(req.id)}
                        className="flex-1 h-6 rounded border border-zinc-300 dark:border-zinc-700 font-mono-tabular cursor-pointer"
                      >
                        Deny
                      </button>
                    </div>
                  </div>
                ))}
                {activeGuests.map((g) => (
                  <div
                    key={g.node_id}
                    className="flex items-center justify-between px-2 py-1.5 rounded border border-zinc-200/70 dark:border-zinc-800 text-[11.5px]"
                  >
                    <div className="flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5 text-emerald-500" />
                      <span>{g.name}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleKickGuest(g.node_id)}
                      className="text-[10px] font-mono-tabular text-red-500 hover:underline cursor-pointer"
                    >
                      Kick
                    </button>
                  </div>
                ))}
                {pendingRequests.length === 0 && activeGuests.length === 0 && (
                  <div className="h-full flex items-center justify-center text-[11.5px] text-zinc-400">
                    No active guests or requests.
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden">
          {!guestConnected ? (
            <div className="flex-1 border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/60 flex flex-col items-center justify-center p-6 text-center">
              <Cloud className="w-8 h-8 text-zinc-400 mb-2" />
              <div className="text-[14px] font-semibold">Join Peer Drive</div>
              <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-1 mb-4 max-w-xs">
                Enter host&apos;s 4-character connect code to browse and download shared files.
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  maxLength={4}
                  value={guestCode}
                  onChange={(e) => setGuestCode(sanitizePairingCode(e.target.value))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleJoinGuest();
                  }}
                  placeholder="CODE"
                  className="w-28 h-9 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-center font-mono text-base font-bold tracking-[0.2em] uppercase"
                />
                <button
                  type="button"
                  onClick={() => void handleJoinGuest()}
                  disabled={guestCode.length !== 4 || guestConnecting}
                  className="h-9 px-4 rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[12px] font-mono-tabular font-bold disabled:opacity-40 cursor-pointer"
                >
                  {guestConnecting ? 'Connecting...' : 'Connect'}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex-1 min-h-0 flex flex-col gap-2.5">
              <div className="shrink-0 flex items-center justify-between border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/60 px-3.5 py-2">
                <span className="text-[12px] font-mono-tabular font-semibold">
                  Connected to Host ({guestCode})
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleRequestUpload()}
                    className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] font-mono-tabular inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Upload className="w-3 h-3" />
                    <span>Upload</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setGuestConnected(false);
                      useDriveStore.setState({ virtualFiles: [] });
                    }}
                    className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] font-mono-tabular text-zinc-600 cursor-pointer inline-flex items-center gap-1"
                  >
                    <X className="w-3 h-3" />
                    <span>Leave</span>
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/50 divide-y divide-zinc-100 dark:divide-zinc-800/80">
                {virtualFiles.length === 0 ? (
                  <div className="p-8 text-center text-[12px] text-zinc-400">
                    Host has not added files yet.
                  </div>
                ) : (
                  virtualFiles.map((file) => (
                    <div
                      key={file.id}
                      className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-[12px]"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold truncate">{file.name}</div>
                        <div className="text-[10.5px] font-mono-tabular text-zinc-400">
                          {formatFileSize(file.size)}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={pendingActionMap[file.id] === 'pending'}
                        onClick={() => void handleRequestDownload(file.id)}
                        className="h-7 px-2.5 rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[11px] font-mono-tabular font-bold inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        <span>
                          {pendingActionMap[file.id] === 'pending' ? 'Requested' : 'Download'}
                        </span>
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
