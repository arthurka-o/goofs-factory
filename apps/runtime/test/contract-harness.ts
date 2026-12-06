import { and, eq } from "drizzle-orm";
import { goofDefinitionVersions } from "@goofs/db";
import type { GoofCapability } from "@goofs/goof-sdk";
import { REPO_ROOT, seededGoof, type TestPlatform } from "./harness";

/**
 * Shared bits for the contract tests.
 *
 * One `contract.test.ts` used to cover the four M-numbered "done when"s plus a few follow-on
 * claims (TTS provider-agnosticism, the `audio` control kind, the `twitch:viewers` capability).
 * Splitting that into one file per describe turned these into the only pieces each one needs —
 * the `contract-*.test.ts` files that import from here are what it became.
 */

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

/**
 * What a definition declared in `capabilities.ts`, read back off the stored version row
 * rather than off the compiled bundle in memory — the row is the thing the platform will
 * query when it wants to reason about a goof it is not currently running.
 */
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
