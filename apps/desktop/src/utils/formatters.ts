export function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0 || !Number.isFinite(bytes)) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  if (i <= 0) return `${Math.round(bytes)} B`;
  const val = bytes / Math.pow(k, i);
  return `${val >= 100 ? val.toFixed(1) : val.toFixed(2)} ${sizes[i]}`;
}

export function formatBitrate(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "0 bps";
  const bps = bytesPerSecond * 8;
  if (bps < 1_000) return `${Math.round(bps)} bps`;
  if (bps < 1_000_000) return `${Math.round(bps / 1_000)} Kbps`;
  if (bps < 1_000_000_000) return `${Math.round(bps / 1_000_000)} Mbps`;
  return `${(bps / 1_000_000_000).toFixed(1)} Gbps`;
}

export function formatEta(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return `${Math.ceil(seconds)}s left`;
  if (seconds < 3600) {
    const mins = Math.ceil(seconds / 60);
    return `~${mins} min left`;
  }
  const hours = Math.ceil(seconds / 3600);
  return `~${hours} hr left`;
}

