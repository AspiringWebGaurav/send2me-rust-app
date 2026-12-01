import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useNotificationStore } from './useNotificationStore';

export interface DriveFile {
  id: string;
  name: string;
  size: number;
  is_folder: boolean;
  added_at: number;
}

export interface DriveGuest {
  node_id: string;
  name: string;
}

export interface DriveRequest {
  id: string;
  request_type: 'Download' | 'Upload';
  guest_node_id: string;
  guest_name: string;
  file_name: string;
  file_size: number;
  timestamp: number;
}

export interface ChatMessage {
  id: string;
  sender_name: string;
  content: string;
  timestamp: number;
  is_host: boolean;
}

interface DriveStateSnapshot {
  isOnline: boolean;
  guestConnected: boolean;
  virtualFiles: DriveFile[];
  remoteFiles: DriveFile[];
  activeGuests: DriveGuest[];
  pendingRequests: DriveRequest[];
}

interface DriveState {
  driveMode: 'host' | 'guest';
  isOnline: boolean;
  guestConnected: boolean;
  guestCode: string;
  activeGuests: DriveGuest[];
  virtualFiles: DriveFile[];
  remoteFiles: DriveFile[];
  pendingRequests: DriveRequest[];
  pendingActionMap: Record<string, 'pending' | 'active'>;
  chatMessages: ChatMessage[];

  setDriveMode: (mode: 'host' | 'guest') => void;
  setGuestCode: (code: string) => void;
  setGuestConnected: (connected: boolean) => void;
  setOnline: (online: boolean) => void;
  addGuest: (guest: DriveGuest) => void;
  removeGuest: (node_id: string) => void;
  addVirtualFile: (file: DriveFile) => void;
  removeVirtualFile: (file_id: string) => void;
  addRequest: (req: DriveRequest) => void;
  removeRequest: (request_id: string) => void;
  setPendingAction: (fileId: string, status: 'pending' | 'active' | null) => void;
  addChatMessage: (msg: ChatMessage) => void;
  fetchDriveState: () => Promise<void>;
  initListeners: () => void;
  clearState: () => void;
}

let driveListenerInitialized = false;

export const useDriveStore = create<DriveState>((set) => ({
  driveMode: 'host',
  isOnline: false,
  guestConnected: false,
  guestCode: '',
  activeGuests: [],
  virtualFiles: [],
  remoteFiles: [],
  pendingRequests: [],
  pendingActionMap: {},
  chatMessages: [],

  setDriveMode: (driveMode) => set({ driveMode }),
  setGuestCode: (guestCode) => set({ guestCode }),
  setGuestConnected: (guestConnected) => set({ guestConnected }),
  setOnline: (online) => set({ isOnline: online }),

  addGuest: (guest) =>
    set((state) => ({
      activeGuests: [...state.activeGuests.filter((g) => g.node_id !== guest.node_id), guest],
    })),

  removeGuest: (node_id) =>
    set((state) => ({
      activeGuests: state.activeGuests.filter((g) => g.node_id !== node_id),
      pendingRequests: state.pendingRequests.filter((r) => r.guest_node_id !== node_id),
    })),

  addVirtualFile: (file) =>
    set((state) => ({
      virtualFiles: [...state.virtualFiles.filter((f) => f.id !== file.id), file],
    })),

  removeVirtualFile: (file_id) =>
    set((state) => ({
      virtualFiles: state.virtualFiles.filter((f) => f.id !== file_id),
    })),

  addRequest: (req) =>
    set((state) => ({
      pendingRequests: [...state.pendingRequests.filter((r) => r.id !== req.id), req],
    })),

  removeRequest: (request_id) =>
    set((state) => ({
      pendingRequests: state.pendingRequests.filter((r) => r.id !== request_id),
    })),

  setPendingAction: (fileId, status) =>
    set((state) => {
      const next = { ...state.pendingActionMap };
      if (status === null) {
        delete next[fileId];
      } else {
        next[fileId] = status;
      }
      return { pendingActionMap: next };
    }),

  addChatMessage: (msg) =>
    set((state) => ({
      chatMessages: [...state.chatMessages, msg],
    })),

  fetchDriveState: async () => {
    try {
      const snap = await invoke<DriveStateSnapshot>('get_drive_state');
      set({
        isOnline: snap.isOnline,
        guestConnected: snap.guestConnected,
        virtualFiles: snap.virtualFiles,
        remoteFiles: snap.remoteFiles,
        activeGuests: snap.activeGuests,
        pendingRequests: snap.pendingRequests,
      });
    } catch {
      // Ignore if backend is still initializing
    }
  },

  initListeners: () => {
    if (driveListenerInitialized) return;
    driveListenerInitialized = true;

    void listen<any>('p2p-drive-event', (event) => {
      const payload = event.payload;
      if (!payload) return;

      if (payload.GuestConnected) {
        useDriveStore.getState().addGuest({
          node_id: payload.GuestConnected.node_id,
          name: payload.GuestConnected.name,
        });
      } else if (payload.GuestDisconnected) {
        useDriveStore.getState().removeGuest(payload.GuestDisconnected.node_id);
      } else if (payload.HostDisconnected !== undefined) {
        set({
          guestConnected: false,
          remoteFiles: [],
          pendingActionMap: {},
        });
      } else if (payload.RequestReceived) {
        const guest = useDriveStore
          .getState()
          .activeGuests.find((g) => g.node_id === payload.RequestReceived.guest_node_id);
        useDriveStore.getState().addRequest({
          id: payload.RequestReceived.request_id,
          request_type: payload.RequestReceived.request_type,
          guest_node_id: payload.RequestReceived.guest_node_id,
          guest_name: guest?.name || 'Guest',
          file_name: payload.RequestReceived.file_name,
          file_size: payload.RequestReceived.file_size,
          timestamp: Date.now(),
        });
      } else if (payload.GuestFilesUpdated) {
        set({ remoteFiles: payload.GuestFilesUpdated.files || [] });
      } else if (payload.GuestDownloadDecision) {
        set({ pendingActionMap: {} });
        if (!payload.GuestDownloadDecision.approved) {
          useNotificationStore.getState().addNotification({
            type: 'warning',
            title: 'Request denied',
            message: 'Host declined the Drive transfer request.',
          });
        }
      } else if (payload.TransferCompleted) {
        set({ pendingActionMap: {} });
        useNotificationStore.getState().addNotification({
          type: 'success',
          title: payload.TransferCompleted.is_upload ? 'Drive upload complete' : 'Drive download complete',
          message: payload.TransferCompleted.file_name,
        });
      } else if (payload.TransferFailed) {
        set({ pendingActionMap: {} });
        useNotificationStore.getState().addNotification({
          type: 'error',
          title: 'Drive transfer failed',
          message: `${payload.TransferFailed.file_name}: ${payload.TransferFailed.error}`,
        });
      }
    });
  },

  clearState: () =>
    set({
      isOnline: false,
      guestConnected: false,
      activeGuests: [],
      virtualFiles: [],
      remoteFiles: [],
      pendingRequests: [],
      pendingActionMap: {},
      chatMessages: [],
    }),
}));
