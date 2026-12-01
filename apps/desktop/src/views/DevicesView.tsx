import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import {
  Check,
  Copy,
  Monitor,
  MonitorSmartphone,
  Plus,
  Send,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { useDeviceStore } from '../stores/useDeviceStore';
import { useTransferStore } from '../stores/useTransferStore';
import { useNavigationStore } from '../stores/useNavigationStore';
import { useNotificationStore } from '../stores/useNotificationStore';
import type { PeerBeacon } from '../models/device';
import { sanitizePairingCode } from '../lib/pairing';
import { ConfirmModal } from '../components/ConfirmModal';

export const DevicesView: React.FC = () => {
  const localDevice = useDeviceStore((s) => s.localDevice);
  const trustedDevices = useDeviceStore((s) => s.trustedDevices);
  const fetchTrustedDevices = useDeviceStore((s) => s.fetchTrustedDevices);
  const pairDevice = useDeviceStore((s) => s.pairDevice);
  const fetchActiveTransfers = useTransferStore((s) => s.fetchActiveTransfers);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const [peers, setPeers] = useState<PeerBeacon[]>([]);
  const [copiedDeviceId, setCopiedDeviceId] = useState<string | null>(null);

  const [showPairBar, setShowPairBar] = useState(false);
  const [pairCode, setPairCode] = useState('');
  const [isPairing, setIsPairing] = useState(false);
  const [copiedOwn, setCopiedOwn] = useState(false);
  const [sendingDeviceId, setSendingDeviceId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    void fetchTrustedDevices();
    invoke<PeerBeacon[]>('get_peers')
      .then((list) => setPeers(Array.isArray(list) ? list : []))
      .catch(() => {});

    let cancelled = false;
    let unsub: (() => void) | null = null;
    listen<PeerBeacon[]>('peers-updated', (event) => {
      const list = Array.isArray(event.payload) ? event.payload : [];
      setPeers(list);
      void fetchTrustedDevices();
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
  }, [fetchTrustedDevices]);

  const ownCode = localDevice?.pairingCode?.toUpperCase() || '....';
  const isSelf = pairCode.length === 4 && pairCode === ownCode;

  const handlePair = async () => {
    if (pairCode.length !== 4 || isSelf || isPairing) return;
    setIsPairing(true);
    try {
      await pairDevice(pairCode);
      setPairCode('');
      setShowPairBar(false);
    } finally {
      setIsPairing(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await invoke('delete_trusted_device', { id });
      await fetchTrustedDevices();
      setConfirmDeleteId(null);
    } catch (e) {
      useNotificationStore.getState().addNotification({
        type: 'error',
        title: 'Could not remove device',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  };

  const handleSendToDevice = async (deviceId: string, pairingCode?: string) => {
    if (!pairingCode) return;
    try {
      const selected = await open({
        multiple: true,
        directory: false,
        title: 'Select files to send',
      });
      if (!selected) return;
      setSendingDeviceId(deviceId);
      const files = Array.isArray(selected) ? selected : [selected];
      await invoke('start_transfer', { targetCode: pairingCode, files });
      await fetchActiveTransfers();
      setActiveTab('active');
    } catch (e) {
      useNotificationStore.getState().addNotification({
        type: 'error',
        title: 'Transfer failed',
        message: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setSendingDeviceId(null);
    }
  };

  return (
    <div className="h-full flex flex-col px-4 py-3 gap-3 overflow-hidden select-none">
      <div className="flex items-center justify-between shrink-0">
        <div>
          <div className="text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
            TRUSTED PEERS
          </div>
          <h1 className="text-[19px] font-bold tracking-tight text-zinc-950 dark:text-zinc-50 leading-tight">
            Devices ({trustedDevices.length}).
          </h1>
        </div>

        <button
          type="button"
          onClick={() => setShowPairBar((s) => !s)}
          className="h-8 px-3 rounded bg-zinc-950 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-[11px] font-mono-tabular font-bold inline-flex items-center gap-1.5 cursor-pointer"
        >
          {showPairBar ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
          <span>{showPairBar ? 'Close' : 'Pair Device'}</span>
        </button>
      </div>

      {/* Inline Pair Bar */}
      {showPairBar && (
        <div className="shrink-0 border border-zinc-200 dark:border-zinc-800 rounded-md bg-zinc-50 dark:bg-zinc-900/70 p-2.5 flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <input
              type="text"
              maxLength={4}
              value={pairCode}
              onChange={(e) => setPairCode(sanitizePairingCode(e.target.value))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handlePair();
              }}
              placeholder="CODE"
              className="w-24 h-8 px-2 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-center font-mono text-sm font-bold tracking-[0.2em] uppercase"
            />
            <button
              type="button"
              onClick={() => void handlePair()}
              disabled={pairCode.length !== 4 || isSelf || isPairing}
              className="h-8 px-3 rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[11px] font-mono-tabular font-bold disabled:opacity-40 cursor-pointer"
            >
              {isPairing ? 'Pairing...' : 'Connect'}
            </button>
            {isSelf && (
              <span className="text-[10.5px] font-mono-tabular text-red-500">Own code</span>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              if (!localDevice?.pairingCode) return;
              navigator.clipboard.writeText(localDevice.pairingCode);
              setCopiedOwn(true);
              window.setTimeout(() => setCopiedOwn(false), 1600);
            }}
            className="h-8 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[11px] font-mono-tabular inline-flex items-center gap-1.5 cursor-pointer"
          >
            <span className="text-zinc-400">Yours:</span>
            <span className="font-bold">{ownCode}</span>
            {copiedOwn ? (
              <Check className="w-3 h-3 text-emerald-500" />
            ) : (
              <Copy className="w-3 h-3 text-zinc-400" />
            )}
          </button>
        </div>
      )}

      {/* Paired Devices Grid */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {trustedDevices.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center border border-zinc-200/80 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/40 p-6">
            <div className="w-10 h-10 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center mb-2.5">
              <MonitorSmartphone className="w-4 h-4 text-zinc-400" />
            </div>
            <div className="text-[13.5px] font-semibold text-zinc-900 dark:text-zinc-100">
              No paired devices
            </div>
            <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-1">
              Click Pair Device above and enter another device&apos;s 4-char code.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2.5">
            {trustedDevices.map((dev) => {
              const livePeer = peers.find(
                (p) => p.pairing_code.toUpperCase() === (dev.pairingCode || '').toUpperCase()
              );
              const isOnline = Boolean(livePeer);
              const hwid = dev.hardwareId || livePeer?.hardware_id || null;

              return (
                <div
                  key={dev.id}
                  className="border border-zinc-200 dark:border-zinc-800 rounded-md bg-white dark:bg-zinc-900/60 p-3 flex flex-col justify-between gap-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 flex items-center justify-center shrink-0">
                        {dev.deviceType === 'mobile' ? (
                          <Smartphone className="w-4 h-4 text-zinc-700 dark:text-zinc-300" />
                        ) : (
                          <Monitor className="w-4 h-4 text-zinc-700 dark:text-zinc-300" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          {dev.name}
                        </div>
                        <div className="text-[10px] font-mono-tabular uppercase text-zinc-400">
                          {dev.os || 'Desktop'} {dev.pairingCode ? `· ${dev.pairingCode}` : ''}
                        </div>
                      </div>
                    </div>

                    <span className="inline-flex items-center gap-1 text-[10px] font-mono-tabular uppercase shrink-0">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          isOnline ? 'bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-600'
                        }`}
                      />
                      <span className={isOnline ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : 'text-zinc-400'}>
                        {isOnline ? 'Online' : 'Offline'}
                      </span>
                    </span>
                  </div>

                  <div className="px-2 py-1 rounded border border-zinc-200/70 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/50 flex items-center justify-between gap-2">
                    <span className="text-[10px] font-mono-tabular text-zinc-700 dark:text-zinc-300 select-text break-all">
                      {hwid || 'ID unavailable (update peer app)'}
                    </span>
                    {hwid && (
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(hwid);
                          setCopiedDeviceId(dev.id);
                          window.setTimeout(() => setCopiedDeviceId(null), 1500);
                        }}
                        title="Copy Hardware ID"
                        className="text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 shrink-0 cursor-pointer"
                      >
                        {copiedDeviceId === dev.id ? (
                          <Check className="w-3 h-3 text-emerald-500" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    )}
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-zinc-100 dark:border-zinc-800/80">
                    <span className="text-[10px] font-mono-tabular text-zinc-400 truncate max-w-[115px]">
                      {dev.lastSeen ? `Seen ${dev.lastSeen.split(' ')[0]}` : 'Paired'}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={!isOnline || !dev.pairingCode || sendingDeviceId === dev.id}
                        onClick={() => void handleSendToDevice(dev.id, dev.pairingCode)}
                        className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] font-mono-tabular font-semibold text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                      >
                        <Send className="w-3 h-3" />
                        <span>{sendingDeviceId === dev.id ? 'Starting' : 'Send'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(dev.id)}
                        title="Remove paired device"
                        className="w-7 h-7 rounded flex items-center justify-center text-zinc-400 hover:text-red-500 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmModal
        isOpen={confirmDeleteId !== null}
        onClose={() => setConfirmDeleteId(null)}
        onConfirm={async () => {
          if (confirmDeleteId) await handleDelete(confirmDeleteId);
        }}
        tone="danger"
        title="Remove Paired Device?"
        description="This device will no longer be trusted for automatic pairing or folder sync."
        confirmLabel="Remove Device"
      />
    </div>
  );
};
