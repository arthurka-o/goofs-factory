/**
 * Unit C. The half of every prompt that describes the platform, derived from the packages
 * themselves so a prompt can never promise a contract that no longer exists.
 */
import type { PlatformId } from "@goofs/goof-sdk";
import type { Lookup } from "./ports";

/** The prompt slots this module computes. Plain text, all of it. */
export interface SurfaceSlots {
  /** Declarations of `goof-sdk` and `overlay-primitives`, for the platforms picked. */
  surface: string;
  /** Every declaration's name and first sentence, so the model knows what it can look up. */
  sdk_index: string;
  /** The `goof-sdk` testing declarations, for the calls that write `logic.test.ts`. */
  testing_surface: string;
  /** The capabilities that have something behind them, one per line. */
  capabilities: string;
  /** Every control kind the panel can render, one per line. */
  controls: string;
  /** The sentence stating which platform the goof targets. */
  platforms: string;
}

export function deriveSurface(_platforms: readonly PlatformId[]): SurfaceSlots {
  throw new Error("not implemented");
}

/** Declarations for the named members, from the same index the surface is rendered from. */
export function createLookup(_platforms: readonly PlatformId[]): Lookup {
  throw new Error("not implemented");
}
