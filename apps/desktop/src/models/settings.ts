export interface SystemConcurrencyOption {
  mode: 'balanced' | 'medium' | 'max_throughput';
  label: string;
  connections: number;
}

export interface SystemConcurrencyProfile {
  cpuCores: number;
  totalRamMb: number;
  availRamMb: number;
  recommendedConnections: number;
  recommendedMode: 'balanced' | 'medium' | 'max_throughput';
  tierLabel: string;
  options: SystemConcurrencyOption[];
}

export interface AppSettings {
  theme: 'light' | 'dark' | 'system';
  downloadsFolder: string;
  autoAcceptTransfers: boolean;
  autoUpdate: boolean;
  autoStart: boolean;
  animationsEnabled: boolean;
  notificationsEnabled: boolean;
  language: string;
  startMinimized: boolean;
  developerMode: boolean;
  rgbMode: boolean;
  maxParallelConnections: number;
  autoConcurrency?: boolean;
  transferEngineMode: 'balanced' | 'medium' | 'max_throughput';
  autoResumeTransfers: boolean;
  enableFolderSync: boolean;
  folderSyncInstalled: boolean;
}
