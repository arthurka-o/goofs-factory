/**
 * The two numbers every meter in the panel is made of: a count, and how much of a cap it is.
 *
 * They were declared twice — once in the streamer's usage panel and once on the admin page —
 * and two copies of a rounding rule is two answers to the same question: a meter that read
 * 97% next to an admin screen that read 94% would be a difference neither page could explain.
 */

/** A count as the panel shows it: grouped thousands, no decimals. */
export function fmt(n: number): string {
  return n.toLocaleString();
}

/** How much of a cap is spent: a whole percent, never over 100, and 0 when there is no cap. */
export function pct(spent: number, cap: number): number {
  return cap > 0 ? Math.min(100, Math.round((spent / cap) * 100)) : 0;
}
