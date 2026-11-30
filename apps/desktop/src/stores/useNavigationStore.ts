import { create } from 'zustand';

export type AppNavTab =
  | 'transfer'
  | 'active'
  | 'history'
  | 'devices'
  | 'sync'
  | 'drive'
  | 'settings';

interface NavigationState {
  activeTab: AppNavTab;
  settingsSubTab: 'general' | 'sync' | 'about' | null;
  setActiveTab: (tab: AppNavTab) => void;
  openSettingsTab: (subTab: 'general' | 'sync' | 'about') => void;
  clearSettingsSubTab: () => void;
}

export const useNavigationStore = create<NavigationState>((set) => ({
  activeTab: 'transfer',
  settingsSubTab: null,
  setActiveTab: (tab) => set({ activeTab: tab }),
  openSettingsTab: (subTab) => set({ activeTab: 'settings', settingsSubTab: subTab }),
  clearSettingsSubTab: () => set({ settingsSubTab: null }),
}));
