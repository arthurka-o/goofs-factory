export function fmt(n: number): string {
  return n.toLocaleString();
}

/** How much of a cap is spent: a whole percent, never over 100, and 0 when there is no cap. */
export function pct(spent: number, cap: number): number {
  return cap > 0 ? Math.min(100, Math.round((spent / cap) * 100)) : 0;
}
