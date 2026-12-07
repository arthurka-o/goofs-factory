/** Twitch sends tier as the strings "1000"/"2000"/"3000"; a Prime sub arrives as "Prime" or "prime" and normalizes to 1. */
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
