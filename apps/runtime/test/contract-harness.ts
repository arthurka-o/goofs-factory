import { and, eq } from "drizzle-orm";
import { goofDefinitionVersions } from "@goofs/db";
import type { GoofCapability } from "@goofs/goof-sdk";
import { REPO_ROOT, seededGoof, type TestPlatform } from "./harness";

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

/** Capabilities must be read from the stored version row, not the in-memory bundle: that row is what the platform queries for a goof it is not running. */
export function declaredCapabilities(
  platform: TestPlatform,
  definitionId: string
): GoofCapability[] {
  const { version } = seededGoof(platform, definitionId);
  const [row] = platform.db
    .select()
    .from(goofDefinitionVersions)
    .where(
      and(
        eq(goofDefinitionVersions.definitionId, definitionId),
        eq(goofDefinitionVersions.version, version)
      )
    )
    .limit(1)
    .all();
  return row.capabilities;
}

export { REPO_ROOT };
