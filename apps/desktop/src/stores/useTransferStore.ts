import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { Transfer } from '../models/transfer';
import { useNotificationStore } from './useNotificationStore';
import { useHistoryStore } from './useHistoryStore';

export interface DiskSpaceAlert {
  transferId: string;
  fileName: string;
  requiredBytes: number;
  availableBytes: number;
  destinationPath: string;
  role: 'sender' | 'receiver';
}

interface TransferState {
  activeTransfers: Transfer[];
  pendingRequests: Transfer[];
  diskSpaceAlert: DiskSpaceAlert | null;
  clearDiskSpaceAlert: () => void;
  fetchActiveTransfers: () => Promise<void>;
  cancelTransfer: (id: string) => Promise<void>;
  pauseTransfer: (id: string) => Promise<void>;
  dismissTransfer: (id: string, moveToHistory?: boolean) => Promise<void>;
  respondToRequest: (id: string, accept: boolean, customPath?: string) => Promise<void>;
  clearCompletedTransfers: () => Promise<void>;
  initListeners: () => void;
}

let listenersDisposer: (() => void) | null = null;
let listenersInitializing = false;

export function disposeTransferListeners() {
  if (listenersDisposer) {
    listenersDisposer();
    listenersDisposer = null;
  }
}

const transferFirstSeenAt = new Map<string, number>();
const PRE_TRANSFER_STATUSES = new Set(['queued', 'preparing', 'waiting', 'connecting']);

function hasTransferStarted(t: Transfer): boolean {
  return !PRE_TRANSFER_STATUSES.has(t.status) || (t.bytesTransferred || 0) > 0;
}

export const useTransferStore = create<TransferState>((set, get) => ({
  activeTransfers: [],
  pendingRequests: [],
  diskSpaceAlert: null,
  clearDiskSpaceAlert: () => set({ diskSpaceAlert: null }),
  fetchActiveTransfers: async () => {
    try {
      const transfers = await invoke<Transfer[]>('get_active_transfers');
      const now = Date.now();
      set((state) => {
        const prevById = new Map(state.activeTransfers.map((t) => [t.id, t]));
        const enriched = transfers.map((t) => {
          const prev = prevById.get(t.id);
          let startedAtLocal = prev?.startedAtLocal ?? transferFirstSeenAt.get(t.id);
          if (!startedAtLocal && hasTransferStarted(t)) {
            startedAtLocal = now;
            transferFirstSeenAt.set(t.id, now);
          }
          return {
            ...t,
            startedAtLocal,
            durationMs: prev?.durationMs,
            stageLogs: prev?.stageLogs ?? [],
          };
        });
        return { activeTransfers: enriched };
      });
    } catch (e) {
      console.error(e);
      useNotificationStore.getState().addNotification({
        type: 'error',
        title: 'Could not load transfers',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  },
  cancelTransfer: async (id: string) => {
    try {
      await invoke('cancel_transfer', { id });
      const transfers = await invoke<Transfer[]>('get_active_transfers');
      set({ activeTransfers: transfers });
    } catch (e) {
      console.error(e);
      useNotificationStore.getState().addNotification({
        type: 'error',
        title: 'Cancel failed',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  },
  pauseTransfer: async (id: string) => {
    try {
      await invoke('pause_transfer', { id });
      get().fetchActiveTransfers();
    } catch (e) {
      console.error(e);
      useNotificationStore.getState().addNotification({
        type: 'error',
        title: 'Pause/resume failed',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  },
  dismissTransfer: async (id: string, moveToHistory = false) => {
    set((state) => ({
      activeTransfers: state.activeTransfers.filter((t) => t.id !== id),
    }));
    try {
      await invoke('dismiss_transfer', { id, moveToHistory });
      if (moveToHistory) {
        void useHistoryStore.getState().fetchHistory();
      }
    } catch (e) {
      console.error(e);
      void get().fetchActiveTransfers();
    }
  },
  clearCompletedTransfers: async () => {
    set((state) => ({
      activeTransfers: state.activeTransfers.filter(t => !['completed', 'failed', 'cancelled'].includes(t.status))
    }));
    try {
      await invoke('clear_finished_transfers');
    } catch (e) {
      console.error(e);
      void get().fetchActiveTransfers();
    }
  },
  respondToRequest: async (id: string, accept: boolean, customPath?: string) => {
    // Snapshot the request before we optimistically remove it, so we can restore on failure.
    const existing = get().pendingRequests.find(r => r.id === id);
    set((state) => ({
      pendingRequests: state.pendingRequests.filter(req => req.id !== id)
    }));
    try {
      await invoke('respond_to_transfer', { id, accept, customPath });
    } catch (e) {
      console.error(e);
      // Roll back so the user can retry.
      if (existing) {
        set((state) => ({ pendingRequests: [...state.pendingRequests, existing] }));
      }
      useNotificationStore.getState().addNotification({
        type: 'error',
        title: accept ? 'Could not accept transfer' : 'Could not decline transfer',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  },
  initListeners: async () => {
    if (listenersDisposer || listenersInitializing) return;
    listenersInitializing = true;

    try {
      const unlistenTransferRequest = await listen<Transfer>('transfer-request', (event) => {
        set((state) => ({
          pendingRequests: state.pendingRequests.some((r) => r.id === event.payload.id)
            ? state.pendingRequests
            : [...state.pendingRequests, event.payload],
        }));
      });

    const unlistenCancelRequest = await listen<string>('cancel-transfer-request', (event) => {
      const req = get().pendingRequests.find((r) => r.id === event.payload);
      set((state) => ({ pendingRequests: state.pendingRequests.filter(req => req.id !== event.payload) }));
      useNotificationStore.getState().addNotification({
        type: 'warning',
        title: 'Transfer canceled by sender',
        message: req ? `${req.fileName} was canceled by the sender.` : 'The sender canceled the transfer request.',
      });
    });

    const unlistenProgress = await listen<Transfer>('transfer-progress', (event) => {
      let becameTerminal = false;
      set((state) => {
        const existingIndex = state.activeTransfers.findIndex(t => t.id === event.payload.id);
        const prev = existingIndex >= 0 ? state.activeTransfers[existingIndex] : null;

        // Surface backend-side failures/cancels to the in-app toast so nothing is silent.
        const prevTerminal = prev && ['completed', 'failed', 'cancelled'].includes(prev.status);
        const nowTerminal = ['completed', 'failed', 'cancelled'].includes(event.payload.status);
        if (prev && !prevTerminal && nowTerminal) {
          becameTerminal = true;
          if (event.payload.status === 'failed') {
            useNotificationStore.getState().addNotification({
              type: 'error',
              title: 'Transfer failed',
              message: `${event.payload.fileName} did not complete.`,
            });
          } else if (
            event.payload.status === 'cancelled' &&
            (event.payload.cancelReason === 'Transfer canceled by sender' ||
              event.payload.cancelReason === 'Transfer canceled by receiver')
          ) {
            useNotificationStore.getState().addNotification({
              type: 'warning',
              title: event.payload.cancelReason,
              message: event.payload.fileName,
            });
          }
        }

        // Preserve fine-grained local-stage progress & forward-only persistence.
        let startedAt = prev?.startedAtLocal ?? transferFirstSeenAt.get(event.payload.id);
        if (!startedAt && hasTransferStarted(event.payload)) {
          startedAt = Date.now();
          transferFirstSeenAt.set(event.payload.id, startedAt);
        }
        const merged: Transfer = prev
          ? {
              ...event.payload,
              bytesTransferred: Math.max(prev.bytesTransferred || 0, event.payload.bytesTransferred || 0),
              progress:
                event.payload.status === 'completed'
                  ? 100
                  : Math.max(prev.progress || 0, event.payload.progress || 0),
              localStage: event.payload.localStage ?? prev.localStage,
              localProgress: event.payload.localProgress ?? prev.localProgress,
              localMessage: event.payload.localMessage ?? prev.localMessage,
              stageLogs: prev.stageLogs,
              durationMs: prev.durationMs,
              startedAtLocal: startedAt,
            }
          : { ...event.payload, startedAtLocal: startedAt, stageLogs: [] };
          
        if (nowTerminal && !prevTerminal && merged.startedAtLocal && !merged.durationMs) {
            merged.durationMs = Date.now() - merged.startedAtLocal;
        }

        if (existingIndex >= 0) {
          const updated = [...state.activeTransfers];
          updated[existingIndex] = merged;
          return { activeTransfers: updated };
        }
        return { activeTransfers: [...state.activeTransfers, merged] };
      });

      // Workaround: Rust never emits `history-updated`, so pull once when a transfer terminates
      // so the persisted history view reflects the just-finished transfer without a manual reload.
      if (becameTerminal) {
        useHistoryStore.getState().fetchHistory();
        // If an update was held/queued in memory waiting for active transfer to finish, trigger it now
        setTimeout(async () => {
          try {
            const { useUpdateStore, hasActiveFileTransfers } = await import('./useUpdateStore');
            const st = useUpdateStore.getState().status;
            if ((st === 'queued' || st === 'waiting_timer') && !hasActiveFileTransfers()) {
              useUpdateStore.getState().evaluateAndApplyUpdate(true);
            }
          } catch {}
        }, 600);
      }
    });

    // Fine-grained local-processing progress (Receiving → Compiling → Finalizing → Renaming → Done).
    // Fires ~10 Hz from the receiver so the second progress bar never freezes.
    const unlistenLocalProgress = await listen<{
      transferId: string;
      stage: 'receiving' | 'compiling' | 'finalizing' | 'renaming' | 'system_scan' | 'done';
      stagePercent: number;
      message: string;
    }>('transfer-local-progress', (event) => {
      const payload = event.payload;
      set((state) => {
        const idx = state.activeTransfers.findIndex(t => t.id === payload.transferId);
        if (idx < 0) return state;
        const updated = [...state.activeTransfers];
        const prevLogs = updated[idx].stageLogs || [];
        const lastLog = prevLogs[prevLogs.length - 1];
        
        let newLogs = prevLogs;
        if (!lastLog || lastLog.stage !== payload.stage) {
            newLogs = [...prevLogs, { stage: payload.stage, message: payload.message, time: Date.now() }];
        }
        
        updated[idx] = {
          ...updated[idx],
          localStage: payload.stage,
          localProgress: Math.max(0, Math.min(100, payload.stagePercent)),
          localMessage: payload.message,
          stageLogs: newLogs,
        };
        return { activeTransfers: updated };
      });
    });

    const unlistenDiskSpace = await listen<DiskSpaceAlert>('insufficient-disk-space', (event) => {
      if (event.payload) {
        set({ diskSpaceAlert: event.payload });
      }
    });

      listenersDisposer = () => {
        unlistenTransferRequest();
        unlistenCancelRequest();
        unlistenProgress();
        unlistenLocalProgress();
        unlistenDiskSpace();
      };
    } finally {
      listenersInitializing = false;
    }
  }
}));
