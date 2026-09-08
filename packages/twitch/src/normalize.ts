/**
 * Twitch sends a subscription tier as `"1000"` / `"2000"` / `"3000"`, and a Prime sub as
 * `"Prime"` or (on some payloads) `"prime"`. "Which paid tier" is the only distinction a goof
 * has ever wanted, and Prime is tier 1's price to the viewer, so it normalizes to `1`.
 */
export function normalizeTier(tier: string | null | undefined): 1 | 2 | 3 {
  switch (tier) {
    case "3000":
      return 3;
    case "2000":
      return 2;
    default:
      return 1;
  }
}
