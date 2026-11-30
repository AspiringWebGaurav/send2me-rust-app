import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { installProductionLockdown } from './utils/productionGuard.ts'

// Initialize early capture reload and refresh lockdown guard across all application windows
installProductionLockdown()

// Browser preview compatibility layer:
// If running in a regular web browser (outside native Tauri webview),
// safely mock Tauri IPC so the UI functions cleanly without errors.
if (typeof window !== 'undefined' && !(window as any).__TAURI_INTERNALS__) {
  (window as any).__TAURI_INTERNALS__ = {
    invoke: async (cmd: string, args?: any) => {
      console.log(`[Browser Mock Tauri IPC] ${cmd}`, args);
      switch (cmd) {
        case 'cmd_get_silicon_hardware_id':
        case 'get_hardware_id':
        case 'get_machine_hwid': {
          let devId = localStorage.getItem('send2me_dev_hwid');
          if (!devId || !devId.startsWith('S2M-')) {
            const rnd = () => Math.floor(Math.random() * 0xffff).toString(16).padStart(4, '0').toUpperCase();
            devId = `S2M-${rnd()}-${rnd()}-${rnd()}-${rnd()}`;
            localStorage.setItem('send2me_dev_hwid', devId);
          }
          return devId;
        }
        case 'cmd_check_is_hardware_banned':
          return localStorage.getItem('send2me_dev_banned') === 'true';
        case 'cmd_get_hardware_ban_reason':
          return localStorage.getItem('send2me_dev_ban_reason') || null;
        case 'cmd_enforce_hardware_ban':
          localStorage.setItem('send2me_dev_banned', 'true');
          if (args?.reason) localStorage.setItem('send2me_dev_ban_reason', String(args.reason));
          return true;
        case 'cmd_lift_hardware_ban':
          localStorage.removeItem('send2me_dev_banned');
          localStorage.removeItem('send2me_dev_ban_reason');
          return true;
        case 'get_app_info':
          return { name: 'Send2Me', version: '0.0.1', os: 'Windows', arch: 'x64' };
        case 'cmd_get_update_bootstrap':
          return { currentVersion: '0.0.1', justUpdated: false, isDev: true };
        case 'get_settings_cached':
        case 'get_settings':
          return {
            theme: 'light',
            downloadsFolder: 'C:\\Users\\Demo\\Downloads',
            autoAcceptTransfers: false,
            autoUpdate: true,
            autoStart: true,
            animationsEnabled: true,
            notificationsEnabled: true,
            language: 'en',
            startMinimized: false,
            developerMode: false,
            rgbMode: false,
            maxParallelConnections: 8,
            transferEngineMode: 'balanced',
            autoResumeTransfers: true,
            enableFolderSync: true,
            folderSyncInstalled: true,
          };
        case 'get_local_device':
        case 'get_my_device_info':
          return {
            id: 'dev-node-001',
            name: 'Send2Me Local PC',
            os: 'Windows 11',
            ip: '127.0.0.1',
            pairingCode: '5737',
            deviceType: 'desktop',
            status: 'online',
            isTrusted: true
          };
        case 'get_security_state':
          return {
            status: 'active',
            last_online: Date.now()
          };
        case 'get_trusted_devices':
        case 'get_bonded_devices':
        case 'get_peers':
          return [];
        case 'get_active_transfers':
        case 'get_transfers':
          return (window as any).__MOCK_ACTIVE_TRANSFERS__ || [];
        case 'get_transfer_history':
        case 'get_history':
          return [];
        case 'check_firewall_permission':
        case 'request_firewall_permission':
          return true;
        case 'activate_background_daemon':
          return true;
        default:
          return [];
      }
    },
    transformCallback: () => () => {},
  };
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
