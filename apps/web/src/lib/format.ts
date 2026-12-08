export function fmt(n: number): string {
  return n.toLocaleString();
}

/** How much of a cap is spent: a whole percent, never over 100, and 0 when there is no cap. */
export function pct(spent: number, cap: number): number {
  return cap > 0 ? Math.min(100, Math.round((spent / cap) * 100)) : 0;
}

/** Bytes as a number a person reads: 812 B, 4 KB, 12.3 MB, 1.40 GB. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
