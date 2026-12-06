import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useHardwareBanStore } from '../stores/useHardwareBanStore';
import { useMarqueeNoticeStore, type MarqueeNotice } from '../stores/useMarqueeNoticeStore';
import { useUpdateStore } from '../stores/useUpdateStore';

const RTDB_BASE_URL =
  'https://gaurav-portfolio-improved-default-rtdb.asia-southeast1.firebasedatabase.app';
const RTDB_APP_PATH = 'ecosystem/apps/send2me';

const MAX_CONSECUTIVE_SSE_ERRORS = 8;
const MIN_STATS_PATCH_INTERVAL_MS = 5000;
const MIN_SYNC_RESPONSE_COOLDOWN_MS = 2000;
const MIN_ATTEST_COOLDOWN_MS = 10000;
const RTDB_FETCH_TIMEOUT_MS = 12000;

async function resolveLiveReportedVersion(): Promise<string> {
  let reportedVersion = (useUpdateStore.getState().currentVersion || '0.0.1').replace(/^v+/i, '');
  try {
    const boot = await invoke<{ currentVersion?: string }>('cmd_get_update_bootstrap');
    if (boot?.currentVersion) {
      reportedVersion = boot.currentVersion.replace(/^v+/i, '');
    }
  } catch {
    try {
      const info = await invoke<{ version?: string }>('get_app_info');
      if (info?.version) {
        reportedVersion = info.version.replace(/^v+/i, '');
      }
    } catch {}
  }
  return reportedVersion;
}

let resolvedEcosystemBaseUrl: string | null = null;
let activeEventSource: EventSource | null = null;
let activeNoticesEventSource: EventSource | null = null;
let noticesReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let noticesRetryAttempts = 0;
let lastHandledSyncRequest = 0;
let lastSyncResponseAt = 0;
let isSyncResponseInFlight = false;
let lastStatsPatchAt = 0;
let lastSyncedTotalBytes = -1;
let lastAttestAt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let sseRetryAttempts = 0;
let isInitialized = false;
let currentBootEpoch = 0;
let syncQueuePromise: Promise<void> = Promise.resolve();

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__);
}

export function isLocalDevRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  const port = window.location.port;

  if (host === 'tauri.localhost') {
    return Boolean((import.meta as any)?.env?.DEV) && (port === '1420' || port === '5173');
  }

  return (
    Boolean((import.meta as any)?.env?.DEV) ||
    port === '1420' ||
    port === '5173' ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.localhost')
  );
}

export function getEcosystemBaseUrl(): string {
  if (resolvedEcosystemBaseUrl) return resolvedEcosystemBaseUrl;

  if (typeof window !== 'undefined' && (import.meta as any)?.env?.DEV) {
    try {
      const custom = localStorage.getItem('send2me_custom_api_url');
      if (custom && (custom.startsWith('https://') || custom.startsWith('http://127.0.0.1') || custom.startsWith('http://localhost'))) {
        return custom;
      }
    } catch {}

    if (isLocalDevRuntime()) {
      return 'http://127.0.0.1:3000';
    }
  }

  return 'https://s2m.apps.gauravpatil.site';
}

interface DirectivePayload {
  action?: string;
  target_hwid?: string;
  reason?: string;
  is_banned?: boolean;
  timestamp?: number;
}

function buildNoticesSignature(list: unknown): string {
  if (!Array.isArray(list) || list.length === 0) return '';
  return list
    .filter((item): item is MarqueeNotice => Boolean(item && typeof item === 'object'))
    .map(
      (n) =>
        `${n.id || ''}:${n.updatedAt || n.createdAt || ''}:${(n.text || '').trim()}:${n.tone || ''}:${n.modeLabel || ''}:${n.modeColor || ''}:${n.direction || ''}:${n.speed ?? 1}:${Boolean(n.showCountdown)}:${n.expiresAt ?? ''}`
    )
    .join('|');
}

function runPacketSync(
  applyToSystem: () => Promise<void> | void,
  shouldRun?: () => boolean
): Promise<void> {
  const execute = async () => {
    if (shouldRun && !shouldRun()) return;
    await applyToSystem();
  };
  syncQueuePromise = syncQueuePromise.then(execute, execute);
  return syncQueuePromise;
}

function syncNotices(list: unknown, pulseOnReveal: boolean): Promise<void> {
  const incomingList = Array.isArray(list) ? list : [];
  const nextSig = buildNoticesSignature(incomingList);

  return runPacketSync(
    async () => {
      const st = useUpdateStore.getState();
      const canShowPacket = st.status === 'idle' && !st.isUpdating && !st.isChecking;
      if (canShowPacket) {
        // 1. 1-100% smooth packet download (3000ms)
        const totalMs = 3000;
        const startedAt = Date.now();
        useUpdateStore.setState({ status: 'downloading', progress: 1, isSilentSync: false });
        while (true) {
          const elapsed = Date.now() - startedAt;
          if (elapsed >= totalMs) break;
          const pct = Math.min(99, Math.max(1, Math.floor((elapsed / totalMs) * 100)));
          useUpdateStore.setState({ progress: pct });
          await new Promise((r) => setTimeout(r, 30));
        }
        useUpdateStore.setState({ progress: 100 });
        await new Promise((r) => setTimeout(r, 120));

        // 2. WORKING (1000ms)
        useUpdateStore.setState({ status: 'working', progress: 100, isSilentSync: false });
        await new Promise((r) => setTimeout(r, 1000));

        // 3. MARQUEE UPDATE / MARQUEE REMOVE (2000ms)
        useUpdateStore.setState({
          status: incomingList.length === 0 ? 'marquee_remove' : 'marquee_update',
          progress: 100,
          isSilentSync: false,
        });
        await new Promise((r) => setTimeout(r, 2000));

        // 4. DISPATCHING (1500ms)
        useUpdateStore.setState({ status: 'dispatching', progress: 100, isSilentSync: false });
        await new Promise((r) => setTimeout(r, 1500));
      }

      // 5. Apply to UI and return APP VERSION to idle
      useMarqueeNoticeStore
        .getState()
        .setNotices(incomingList, pulseOnReveal && incomingList.length > 0);
      if (canShowPacket && useUpdateStore.getState().status === 'dispatching') {
        useUpdateStore.setState({ status: 'idle', progress: 0, isSilentSync: false });
      }
    },
    () => nextSig !== buildNoticesSignature(useMarqueeNoticeStore.getState().notices)
  );
}

export async function handleDirectivePayload(
  payload: DirectivePayload,
  hwid: string
): Promise<void> {
  if (!payload) return;

  if (typeof payload.is_banned === 'boolean') {
    if (payload.is_banned) {
      await runPacketSync(async () => {
        if (useHardwareBanStore.getState().isBanned) return;
        await useHardwareBanStore.getState().enforceBanLive(payload.reason);
      });
    } else {
      await liftBanWithTransition();
    }
    return;
  }

  if (!payload.action) return;

  const target = (payload.target_hwid || '').trim().toUpperCase();
  const current = hwid.trim().toUpperCase();

  if (target && target !== current && target !== '*') return;

  const actionUpper = payload.action.toUpperCase();
  if (actionUpper === 'BAN' || actionUpper === 'HARDWARE_BAN') {
    await runPacketSync(async () => {
      if (useHardwareBanStore.getState().isBanned) return;
      await useHardwareBanStore
        .getState()
        .enforceBanLive(payload.reason || 'You have been banned from ADMIN');
    });
  } else if (actionUpper === 'UNBAN' || actionUpper === 'HARDWARE_UNBAN') {
    await liftBanWithTransition();
  }
}

async function liftBanWithTransition(): Promise<void> {
  let didReinstate = false;
  try {
    await runPacketSync(async () => {
      if (!useHardwareBanStore.getState().isBanned) return;
      didReinstate = true;
      const startedAt = Date.now();
      useHardwareBanStore.getState().setReinstating(true);
      await useHardwareBanStore.getState().liftBanLive();
      const remainingMs = Math.max(0, 1200 - (Date.now() - startedAt));
      if (remainingMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, remainingMs));
      }
      useHardwareBanStore.getState().setReinstating(false);
    });
  } finally {
    if (didReinstate) {
      useHardwareBanStore.getState().setReinstating(false);
    }
  }
}

const LIFETIME_BYTES_STORAGE_KEY = 'send2me_lifetime_transferred_bytes';

function readCachedLifetimeBytes(): number {
  try {
    const raw = localStorage.getItem(LIFETIME_BYTES_STORAGE_KEY);
    const n = raw ? Number(raw) : 0;
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

function writeCachedLifetimeBytes(bytes: number): void {
  try {
    localStorage.setItem(LIFETIME_BYTES_STORAGE_KEY, String(bytes));
  } catch {}
}

export function sumSend2MeHistoryBytes(
  history: Array<{ fileSize?: number; file_size?: number; status?: string }>
): number {
  const sum = history.reduce((acc, rec) => {
    const sz = Number(rec?.fileSize ?? rec?.file_size ?? 0);
    const st = String(rec?.status || '').toLowerCase();
    if (!Number.isFinite(sz) || sz <= 0) return acc;
    if (st === 'failed' || st === 'cancelled') return acc;
    return acc + sz;
  }, 0);
  const lifetime = Math.max(readCachedLifetimeBytes(), sum);
  if (lifetime > 0) writeCachedLifetimeBytes(lifetime);
  return lifetime;
}

async function readLiveTotalBytes(): Promise<number> {
  let totalBytes = readCachedLifetimeBytes();
  try {
    const rustTotal = await invoke<number>('cmd_get_lifetime_transferred_bytes');
    if (typeof rustTotal === 'number' && Number.isFinite(rustTotal) && rustTotal > totalBytes) {
      totalBytes = rustTotal;
    }
  } catch {}
  try {
    const history = await invoke<Array<{ fileSize?: number; file_size?: number; status?: string }>>(
      'get_transfer_history'
    );
    if (Array.isArray(history)) {
      const historySum = sumSend2MeHistoryBytes(history);
      if (historySum > totalBytes) totalBytes = historySum;
    }
  } catch {}
  if (totalBytes > 0) writeCachedLifetimeBytes(totalBytes);
  return totalBytes;
}

export async function syncLifetimeBytesToFirebase(bytes?: number): Promise<void> {
  const hwid = useHardwareBanStore.getState().hwid;
  if (!hwid || !isTauriRuntime()) return;
  try {
    const rawBytes =
      typeof bytes === 'number' && Number.isFinite(bytes) ? bytes : await readLiveTotalBytes();
    const totalBytes = Math.max(readCachedLifetimeBytes(), rawBytes);
    if (totalBytes > 0) writeCachedLifetimeBytes(totalBytes);
    const now = Date.now();
    if (totalBytes === lastSyncedTotalBytes) return;
    if (now - lastStatsPatchAt < MIN_STATS_PATCH_INTERVAL_MS) return;

    lastStatsPatchAt = now;
    lastSyncedTotalBytes = totalBytes;
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), RTDB_FETCH_TIMEOUT_MS);
    try {
      await fetch(`${RTDB_BASE_URL}/${RTDB_APP_PATH}/machines/${encodeURIComponent(hwid)}.json`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hwid,
          total_bytes: totalBytes,
          last_seen: now,
        }),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(tid);
    }
  } catch {}
}

async function attestDevice(hwid: string, bootEpoch: number): Promise<string | null> {
  const nowCheck = Date.now();
  if (nowCheck - lastAttestAt < MIN_ATTEST_COOLDOWN_MS && resolvedEcosystemBaseUrl) {
    return resolvedEcosystemBaseUrl;
  }
  lastAttestAt = nowCheck;

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const reportedVersion = await resolveLiveReportedVersion();

    const totalBytes = await readLiveTotalBytes();
    const machineUrl = `${RTDB_BASE_URL}/${RTDB_APP_PATH}/machines/${encodeURIComponent(hwid)}.json`;
    const noticesUrl = `${RTDB_BASE_URL}/${RTDB_APP_PATH}/notices.json`;

    const controller = new AbortController();
    timeoutId = setTimeout(() => controller.abort(), RTDB_FETCH_TIMEOUT_MS);

    const now = Date.now();
    let installedAt = now;
    try {
      const cached = localStorage.getItem('send2me_installed_at');
      const parsed = cached ? Number(cached) : 0;
      if (Number.isFinite(parsed) && parsed > 0) {
        installedAt = parsed;
      } else {
        localStorage.setItem('send2me_installed_at', String(now));
      }
    } catch {}

    const [machineGetRes, noticesRes] = await Promise.all([
      fetch(machineUrl, { signal: controller.signal }),
      fetch(noticesUrl, { signal: controller.signal }),
    ]);

    const existingMachine = machineGetRes.ok
      ? await machineGetRes.json().catch(() => null)
      : null;

    if (bootEpoch !== currentBootEpoch) return RTDB_BASE_URL;

    const patchRes = await fetch(machineUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hwid,
        version: reportedVersion,
        os: 'Windows 11 x64 (NTFS Silicon Enforced)',
        last_seen: now,
        ...(!existingMachine?.installed_at ? { installed_at: installedAt } : {}),
        ...(existingMachine?.is_uninstalled === true ? { reinstalled_at: now } : {}),
        is_connected: true,
        is_uninstalled: false,
        hidden_from_table: false,
        ...(existingMachine?.is_banned !== true ? { is_banned: false } : {}),
        total_bytes: totalBytes,
      }),
      signal: controller.signal,
    });

    if (patchRes.ok) {
      if (bootEpoch !== currentBootEpoch) return RTDB_BASE_URL;
      resolvedEcosystemBaseUrl = RTDB_BASE_URL;
      lastSyncedTotalBytes = totalBytes;
      lastStatsPatchAt = now;

      if (existingMachine?.installed_at && Number(existingMachine.installed_at) > 0) {
        try {
          localStorage.setItem('send2me_installed_at', String(existingMachine.installed_at));
        } catch {}
      }

      if (noticesRes.ok) {
        const noticesRaw = await noticesRes.json().catch(() => null);
        if (noticesRaw && typeof noticesRaw === 'object') {
          const nowMs = Date.now();
          const list = Object.values(noticesRaw as Record<string, MarqueeNotice>).filter(
            (n) =>
              n &&
              typeof n === 'object' &&
              n.text &&
              n.active !== false &&
              (!n.expiresAt || Number(n.expiresAt) > nowMs)
          );
          await syncNotices(list, true);
        }
      }

      if (bootEpoch !== currentBootEpoch) return RTDB_BASE_URL;

      if (existingMachine && existingMachine.is_banned === true) {
        if (!useHardwareBanStore.getState().isBanned) {
          await handleDirectivePayload(
            {
              action: 'HARDWARE_BAN',
              target_hwid: hwid,
              reason: existingMachine.ban_reason || 'You have been banned from ADMIN',
            },
            hwid
          );
        }
      } else if (existingMachine && existingMachine.is_banned !== true) {
        if (useHardwareBanStore.getState().isBanned) {
          await handleDirectivePayload({ action: 'HARDWARE_UNBAN', target_hwid: hwid }, hwid);
        }
      }
      return RTDB_BASE_URL;
    }
  } catch {
    if (isLocalDevRuntime()) {
      try {
        const res = await fetch('http://127.0.0.1:3000/api/send2me/attest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            hwid,
            version: (useUpdateStore.getState().currentVersion || '0.0.1').replace(/^v+/i, ''),
            os: 'Windows 11 x64 (NTFS Silicon Enforced)',
            is_uninstalled: false,
            total_bytes: await readLiveTotalBytes(),
          }),
        });
        if (res.ok) {
          resolvedEcosystemBaseUrl = 'http://127.0.0.1:3000';
          return 'http://127.0.0.1:3000';
        }
      } catch {}
    }
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }

  return null;
}

function bootEpochMismatch(streamBootEpoch: number): boolean {
  return !isInitialized || streamBootEpoch !== currentBootEpoch;
}

function connectDirectiveStream(hwid: string): void {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (activeEventSource) {
    try {
      activeEventSource.close();
    } catch {}
    activeEventSource = null;
  }
  if (noticesReconnectTimer) {
    clearTimeout(noticesReconnectTimer);
    noticesReconnectTimer = null;
  }
  if (activeNoticesEventSource) {
    try {
      activeNoticesEventSource.close();
    } catch {}
    activeNoticesEventSource = null;
  }

  const machineStreamUrl = `${RTDB_BASE_URL}/${RTDB_APP_PATH}/machines/${encodeURIComponent(hwid)}.json`;
  const noticesStreamUrl = `${RTDB_BASE_URL}/${RTDB_APP_PATH}/notices.json`;
  const streamBootEpoch = currentBootEpoch;

  try {
    let machineSnapshot: Record<string, any> = {};
    const es = new EventSource(machineStreamUrl);
    activeEventSource = es;

    const processMachineSnapshot = async () => {
      if (bootEpochMismatch(streamBootEpoch)) return;
      if (machineSnapshot.is_banned === true && !useHardwareBanStore.getState().isBanned) {
        await handleDirectivePayload(
          {
            action: 'HARDWARE_BAN',
            target_hwid: hwid,
            reason: machineSnapshot.ban_reason || 'You have been banned from ADMIN',
          },
          hwid
        );
      } else if (
        Object.keys(machineSnapshot).length > 0 &&
        machineSnapshot.is_banned !== true &&
        useHardwareBanStore.getState().isBanned
      ) {
        await handleDirectivePayload({ action: 'HARDWARE_UNBAN', target_hwid: hwid }, hwid);
      }

      const reqTs = Number(machineSnapshot.sync_request || 0);
      const ackTs = Number(machineSnapshot.sync_ack || 0);
      const now = Date.now();
      if (
        reqTs > 0 &&
        reqTs > lastHandledSyncRequest &&
        reqTs > ackTs &&
        !isSyncResponseInFlight &&
        now - lastSyncResponseAt >= MIN_SYNC_RESPONSE_COOLDOWN_MS
      ) {
        isSyncResponseInFlight = true;
        lastHandledSyncRequest = reqTs;
        lastSyncResponseAt = now;
        const ctrl = new AbortController();
        const tid = setTimeout(() => ctrl.abort(), RTDB_FETCH_TIMEOUT_MS);
        try {
          const [liveBytes, liveVersion] = await Promise.all([
            readLiveTotalBytes(),
            resolveLiveReportedVersion(),
          ]);
          lastSyncedTotalBytes = liveBytes;
          lastStatsPatchAt = Date.now();
          await fetch(machineStreamUrl, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              version: liveVersion,
              total_bytes: liveBytes,
              sync_ack: reqTs,
              is_connected: true,
              last_seen: Date.now(),
            }),
            signal: ctrl.signal,
          });
        } catch {
        } finally {
          clearTimeout(tid);
          isSyncResponseInFlight = false;
        }
      } else if (Object.keys(machineSnapshot).length > 0) {
        const liveVersion = await resolveLiveReportedVersion();
        const snapshotVersion = String(machineSnapshot.version || '').replace(/^v+/i, '');
        if (snapshotVersion !== liveVersion || machineSnapshot.is_connected !== true) {
          fetch(machineStreamUrl, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              version: liveVersion,
              is_connected: true,
              last_seen: Date.now(),
            }),
          }).catch(() => {});
        }
      }
    };

    const handleMachineRtdbEvent = (raw: string, isPatch: boolean) => {
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return;
        const p = String(parsed.path || '/');
        const d = parsed.data;
        if (p === '/') {
          if (isPatch && d && typeof d === 'object') {
            machineSnapshot = { ...machineSnapshot, ...d };
          } else {
            machineSnapshot = d && typeof d === 'object' ? { ...d } : {};
          }
        } else {
          const parts = p.replace(/^\/+/, '').split('/').filter(Boolean);
          const key = parts[0];
          const subKey = parts[1];
          if (key && subKey) {
            machineSnapshot[key] = {
              ...(typeof machineSnapshot[key] === 'object' && machineSnapshot[key] ? machineSnapshot[key] : {}),
              [subKey]: d,
            };
          } else if (key) {
            if (isPatch && d && typeof d === 'object' && typeof machineSnapshot[key] === 'object') {
              machineSnapshot[key] = { ...machineSnapshot[key], ...d };
            } else {
              machineSnapshot[key] = d;
            }
          }
        }
        void processMachineSnapshot();
      } catch {}
    };

    es.onopen = () => {
      sseRetryAttempts = 0;
    };
    es.addEventListener('put', (e: MessageEvent) => {
      if (e.data) handleMachineRtdbEvent(e.data, false);
    });
    es.addEventListener('patch', (e: MessageEvent) => {
      if (e.data) handleMachineRtdbEvent(e.data, true);
    });

    es.onerror = () => {
      try {
        es.close();
      } catch {}
      if (activeEventSource === es) activeEventSource = null;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (sseRetryAttempts >= MAX_CONSECUTIVE_SSE_ERRORS) {
        return;
      }

      const delayMs = Math.min(60000, 3000 * Math.pow(2, Math.min(sseRetryAttempts, 5)));
      sseRetryAttempts += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (isInitialized && streamBootEpoch === currentBootEpoch) {
          connectDirectiveStream(hwid);
        }
      }, delayMs);
    };

    let noticesMap: Record<string, MarqueeNotice> = {};
    const nes = new EventSource(noticesStreamUrl);
    activeNoticesEventSource = nes;

    const flushNotices = async () => {
      if (bootEpochMismatch(streamBootEpoch)) return;
      const nowMs = Date.now();
      const activeList = Object.values(noticesMap).filter(
        (n) =>
          n &&
          typeof n === 'object' &&
          n.text &&
          n.active !== false &&
          (!n.expiresAt || Number(n.expiresAt) > nowMs)
      );
      await syncNotices(activeList, true);
    };

    const handleNoticesRtdbEvent = (raw: string, isPatch: boolean) => {
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return;
        const p = String(parsed.path || '/');
        const d = parsed.data;
        if (p === '/') {
          if (isPatch && d && typeof d === 'object') {
            noticesMap = { ...noticesMap, ...d };
          } else {
            noticesMap = d && typeof d === 'object' ? { ...d } : {};
          }
        } else {
          const parts = p.replace(/^\/+/, '').split('/').filter(Boolean);
          const id = parts[0];
          const subKey = parts[1];
          if (id && subKey) {
            const cur = noticesMap[id];
            if (cur && typeof cur === 'object') {
              noticesMap[id] = { ...cur, [subKey]: d };
            }
          } else if (id) {
            if (d === null || d === undefined) {
              delete noticesMap[id];
            } else if (isPatch && typeof d === 'object') {
              noticesMap[id] = { ...(noticesMap[id] || {}), ...d };
            } else {
              noticesMap[id] = d;
            }
          }
        }
        void flushNotices();
      } catch {}
    };

    nes.onopen = () => {
      noticesRetryAttempts = 0;
    };
    nes.addEventListener('put', (e: MessageEvent) => {
      if (e.data) handleNoticesRtdbEvent(e.data, false);
    });
    nes.addEventListener('patch', (e: MessageEvent) => {
      if (e.data) handleNoticesRtdbEvent(e.data, true);
    });
    nes.onerror = () => {
      try {
        nes.close();
      } catch {}
      if (activeNoticesEventSource === nes) activeNoticesEventSource = null;
      if (noticesReconnectTimer) clearTimeout(noticesReconnectTimer);
      if (noticesRetryAttempts >= MAX_CONSECUTIVE_SSE_ERRORS) {
        return;
      }
      const delayMs = Math.min(60000, 5000 * Math.pow(2, Math.min(noticesRetryAttempts, 4)));
      noticesRetryAttempts += 1;
      noticesReconnectTimer = setTimeout(() => {
        noticesReconnectTimer = null;
        if (isInitialized && streamBootEpoch === currentBootEpoch) {
          connectDirectiveStream(hwid);
        }
      }, delayMs);
    };
  } catch {}
}

let isRecoveryAttestInFlight = false;
let lastHeartbeatAt = 0;
const HEARTBEAT_INTERVAL_MS = 240_000;

async function sendPresenceHeartbeat(hwid: string): Promise<void> {
  if (!hwid || !isTauriRuntime()) return;
  const now = Date.now();
  lastHeartbeatAt = now;
  try {
    const totalBytes = await readLiveTotalBytes();
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), RTDB_FETCH_TIMEOUT_MS);
    try {
      await fetch(`${RTDB_BASE_URL}/${RTDB_APP_PATH}/machines/${encodeURIComponent(hwid)}.json`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hwid,
          is_connected: true,
          last_seen: now,
          total_bytes: totalBytes,
        }),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(tid);
    }
  } catch {}
}

export function ensureDirectiveStreamConnected(): void {
  const hwid = useHardwareBanStore.getState().hwid;
  if (!hwid || !isInitialized) return;

  if (!resolvedEcosystemBaseUrl) {
    if (isRecoveryAttestInFlight) return;
    isRecoveryAttestInFlight = true;
    const capturedEpoch = currentBootEpoch;
    attestDevice(hwid, capturedEpoch)
      .then((attestedBase) => {
        if (attestedBase && isInitialized && capturedEpoch === currentBootEpoch) {
          connectDirectiveStream(hwid);
        }
      })
      .catch(() => {})
      .finally(() => {
        isRecoveryAttestInFlight = false;
      });
    return;
  }

  if (
    !activeEventSource ||
    activeEventSource.readyState === EventSource.CLOSED ||
    !activeNoticesEventSource ||
    activeNoticesEventSource.readyState === EventSource.CLOSED
  ) {
    sseRetryAttempts = 0;
    noticesRetryAttempts = 0;
    connectDirectiveStream(hwid);
  }

  if (Date.now() - lastHeartbeatAt >= 60_000) {
    void sendPresenceHeartbeat(hwid);
  }
}

export function initHardwareEventService(): () => void {
  if (isInitialized) return () => {};
  isInitialized = true;
  sseRetryAttempts = 0;
  const bootEpoch = ++currentBootEpoch;

  let currentHwid = '';
  const handleOnline = () => {
    if (bootEpoch === currentBootEpoch && currentHwid) {
      sseRetryAttempts = 0;
      noticesRetryAttempts = 0;
      ensureDirectiveStreamConnected();
    }
  };
  window.addEventListener('online', handleOnline);

  const handleBeforeUnload = () => {
    if (!currentHwid || !isTauriRuntime()) return;
    const totalBytes = readCachedLifetimeBytes();
    fetch(`${RTDB_BASE_URL}/${RTDB_APP_PATH}/machines/${encodeURIComponent(currentHwid)}.json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        is_connected: false,
        last_seen: Date.now(),
        ...(totalBytes > 0 ? { total_bytes: totalBytes } : {}),
      }),
      keepalive: true,
    }).catch(() => {});
  };
  window.addEventListener('beforeunload', handleBeforeUnload);

  let unlistenLifetimeBytes: (() => void) | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  (async () => {
    if (!isTauriRuntime()) {
      return;
    }
    try {
      unlistenLifetimeBytes = await listen<number>('lifetime-bytes-updated', (event) => {
        if (bootEpoch !== currentBootEpoch) return;
        const val = Number(event.payload);
        if (Number.isFinite(val) && val > 0) {
          void syncLifetimeBytesToFirebase(val);
        }
      });

      await useHardwareBanStore.getState().initBanStatus();
      if (bootEpoch !== currentBootEpoch) return;
      currentHwid = useHardwareBanStore.getState().hwid;
      if (!currentHwid) return;

      let attestedBase = await attestDevice(currentHwid, bootEpoch);
      if (bootEpoch !== currentBootEpoch) return;

      if (attestedBase || isTauriRuntime()) {
        connectDirectiveStream(currentHwid);
      }

      heartbeatTimer = setInterval(() => {
        if (bootEpoch !== currentBootEpoch || !currentHwid) return;
        ensureDirectiveStreamConnected();
        void sendPresenceHeartbeat(currentHwid);
      }, HEARTBEAT_INTERVAL_MS);

      if (!attestedBase) {
        for (const delayMs of [4000, 10000, 25000, 45000]) {
          await new Promise((r) => setTimeout(r, delayMs));
          if (bootEpoch !== currentBootEpoch || resolvedEcosystemBaseUrl) break;
          attestedBase = await attestDevice(currentHwid, bootEpoch);
          if (attestedBase) break;
        }
      }
    } catch {}
  })();

  return () => {
    currentBootEpoch++;
    isInitialized = false;
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('beforeunload', handleBeforeUnload);
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (unlistenLifetimeBytes) {
      try {
        unlistenLifetimeBytes();
      } catch {}
      unlistenLifetimeBytes = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (noticesReconnectTimer) {
      clearTimeout(noticesReconnectTimer);
      noticesReconnectTimer = null;
    }
    if (activeEventSource) {
      try {
        activeEventSource.close();
      } catch {}
      activeEventSource = null;
    }
    if (activeNoticesEventSource) {
      try {
        activeNoticesEventSource.close();
      } catch {}
      activeNoticesEventSource = null;
    }
  };
}
