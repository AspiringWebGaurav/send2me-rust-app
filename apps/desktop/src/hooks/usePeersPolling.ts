import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PeerBeacon } from "../models/device";

/**
 * Polls the backend for live LAN peers at a fixed interval.
 * Returns the latest peer list and a manual refresh function.
 */
export function usePeersPolling(intervalMs: number = 3000): {
  peers: PeerBeacon[];
  refresh: () => void;
} {
  const [peers, setPeers] = useState<PeerBeacon[]>([]);

  const refresh = () => {
    invoke<PeerBeacon[]>("get_peers")
      .then((p) => setPeers(Array.isArray(p) ? p : []))
      .catch(() => { /* network polling — failures are transient, no toast needed */ });
  };

  useEffect(() => {
    refresh();
    const id = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        refresh();
      }
    }, intervalMs);
    const onVis = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [intervalMs]);

  return { peers, refresh };
}
