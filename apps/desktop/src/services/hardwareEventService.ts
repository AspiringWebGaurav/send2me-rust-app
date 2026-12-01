import { invoke } from '@tauri-apps/api/core';
import { useHardwareBanStore } from '../stores/useHardwareBanStore';
import { useMarqueeNoticeStore, type MarqueeNotice } from '../stores/useMarqueeNoticeStore';
import { useUpdateStore } from '../stores/useUpdateStore';

let resolvedEcosystemBaseUrl: string | null = null;
let activeEventSource: EventSource | null = null;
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

async function attestDevice(hwid: string, bootEpoch: number): Promise<string | null> {
  const preferred = getEcosystemBaseUrl();
  const candidates = !isTauriRuntime()
    ? ['http://127.0.0.1:3000']
    : isLocalDevRuntime()
    ? [preferred, 'http://127.0.0.1:3000', 'https://s2m.apps.gauravpatil.site']
    : [preferred, 'https://s2m.apps.gauravpatil.site'];

  const uniqueCandidates = Array.from(new Set(candidates));

  for (const candidate of uniqueCandidates) {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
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

      const controller = new AbortController();
      timeoutId = setTimeout(() => controller.abort(), 6000);

      const res = await fetch(`${candidate}/api/send2me/attest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hwid,
          version: reportedVersion,
          os: 'Windows 11 x64 (NTFS Silicon Enforced)',
        }),
        signal: controller.signal,
      });

      if (res.ok) {
        if (bootEpoch !== currentBootEpoch) return candidate;
        resolvedEcosystemBaseUrl = candidate;
        const data = await res.json();
        if (bootEpoch !== currentBootEpoch) return candidate;

        if (data && Array.isArray(data.notices)) {
          await syncNotices(data.notices, true);
        }

        if (data && data.is_banned === true) {
          if (!useHardwareBanStore.getState().isBanned) {
            await handleDirectivePayload(
              {
                action: 'HARDWARE_BAN',
                target_hwid: hwid,
                reason: data.reason || 'You have been banned from ADMIN',
              },
              hwid
            );
          }
        } else if (data && data.is_banned === false) {
          if (useHardwareBanStore.getState().isBanned) {
            await handleDirectivePayload({ action: 'HARDWARE_UNBAN', target_hwid: hwid }, hwid);
          }
        }
        return candidate;
      }
    } catch {
      // try next candidate quietly
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    }
  }

  return null;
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

  const baseUrl = resolvedEcosystemBaseUrl || getEcosystemBaseUrl();
  const streamUrl = `${baseUrl}/api/send2me/stream/${encodeURIComponent(hwid)}`;

  try {
    const es = new EventSource(streamUrl);
    activeEventSource = es;

    es.onopen = () => {
      sseRetryAttempts = 0;
    };

    es.addEventListener('connected', () => {
      sseRetryAttempts = 0;
    });

    const onIncomingData = async (raw: string) => {
      try {
        const payload = JSON.parse(raw) as DirectivePayload;
        await handleDirectivePayload(payload, hwid);
      } catch {}
    };

    es.addEventListener('directive', (e: MessageEvent) => {
      if (e.data) void onIncomingData(e.data);
    });

    es.addEventListener('status', (e: MessageEvent) => {
      if (e.data) void onIncomingData(e.data);
    });

    es.addEventListener('notices', async (e: MessageEvent) => {
      if (!e.data) return;
      try {
        const parsed = JSON.parse(e.data);
        if (!parsed || !Array.isArray(parsed.notices)) return;
        await syncNotices(parsed.notices, true);
      } catch {}
    });

    es.onmessage = (e: MessageEvent) => {
      if (e.data) void onIncomingData(e.data);
    };

    const streamBootEpoch = currentBootEpoch;
    es.onerror = () => {
      try {
        es.close();
      } catch {}
      if (activeEventSource === es) activeEventSource = null;
      if (reconnectTimer) clearTimeout(reconnectTimer);

      const delayMs = Math.min(60000, 3000 * Math.pow(2, Math.min(sseRetryAttempts, 5)));
      sseRetryAttempts += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (isInitialized && streamBootEpoch === currentBootEpoch) {
          connectDirectiveStream(hwid);
        }
      }, delayMs);
    };
  } catch {}
}

let isRecoveryAttestInFlight = false;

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

  if (!activeEventSource || activeEventSource.readyState === EventSource.CLOSED) {
    connectDirectiveStream(hwid);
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
      ensureDirectiveStreamConnected();
    }
  };
  window.addEventListener('online', handleOnline);

  (async () => {
    try {
      await useHardwareBanStore.getState().initBanStatus();
      if (bootEpoch !== currentBootEpoch) return;
      currentHwid = useHardwareBanStore.getState().hwid;
      if (!currentHwid) return;

      const attestedBase = await attestDevice(currentHwid, bootEpoch);
      if (bootEpoch !== currentBootEpoch) return;

      if (attestedBase || isTauriRuntime()) {
        connectDirectiveStream(currentHwid);
      }
    } catch {}
  })();

  return () => {
    currentBootEpoch++;
    isInitialized = false;
    window.removeEventListener('online', handleOnline);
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
  };
}
