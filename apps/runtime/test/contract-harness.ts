import { eq } from "drizzle-orm";
import { goofDefinitions } from "@goofs/db";
import type { PickedId } from "@goofs/goof-sdk";
import { REPO_ROOT, type TestPlatform } from "./harness";

export interface SpotlightState {
  selected: { userId: string; displayName: string } | null;
  imageUrl: string | null;
  lastSpoken: string | null;
}

export interface BingoState {
  size: number;
  cells: string[];
  marked: number[];
  lines: number[][];
}

export interface CurtainState {
  covered: boolean;
  viewers: number | null;
}

export const SPOTLIGHT = "def-spotlight";
export const BINGO = "def-bingo";
export const CURTAIN = "def-curtain";
export const SOUNDBOARD = "def-soundboard";

/** The drivers a seeded goof reaches for: the definition's own `picked` column. */
export function pickedDrivers(
  platform: TestPlatform,
  definitionId: string
): PickedId[] {
  const [row] = platform.db
    .select({ picked: goofDefinitions.picked })
    .from(goofDefinitions)
    .where(eq(goofDefinitions.id, definitionId))
    .limit(1)
    .all();
  return row?.picked ?? [];
}

export { REPO_ROOT };
