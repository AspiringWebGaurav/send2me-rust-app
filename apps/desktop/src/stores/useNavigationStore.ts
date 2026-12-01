import { create } from 'zustand';

export type AppNavTab =
  | 'transfer'
  | 'active'
  | 'history'
  | 'devices'
  | 'sync'
  | 'drive'
  | 'settings';

export type TransferMode = 'send' | 'receive';

interface NavigationState {
  activeTab: AppNavTab;
  settingsSubTab: 'general' | 'sync' | 'about' | null;
  transferMode: TransferMode;
  isSendingInFlight: boolean;
  setActiveTab: (tab: AppNavTab) => void;
  setTransferMode: (mode: TransferMode) => void;
  setIsSendingInFlight: (sending: boolean) => void;
  openSettingsTab: (subTab: 'general' | 'sync' | 'about') => void;
  clearSettingsSubTab: () => void;
}

export const useNavigationStore = create<NavigationState>((set) => ({
  activeTab: 'transfer',
  settingsSubTab: null,
  transferMode: 'send',
  isSendingInFlight: false,
  setActiveTab: (tab) => set({ activeTab: tab }),
  setTransferMode: (mode) => set({ transferMode: mode }),
  setIsSendingInFlight: (sending) => set({ isSendingInFlight: sending }),
  openSettingsTab: (subTab) => set({ activeTab: 'settings', settingsSubTab: subTab }),
  clearSettingsSubTab: () => set({ settingsSubTab: null }),
}));
