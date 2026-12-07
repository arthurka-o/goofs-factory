/**
 * Reserved `twitch:channel-points`/`twitch:predictions`/`twitch:polls`/`twitch:hype-train` have no namespace yet;
 * declaring one is a validation error until a goof forces the shape.
 */
export type GoofCapability =
  | "chat:read"
  | "chat:send"
  | "pool"
  | "tts"
  | "llm"
  | "audio"
  | "twitch:viewers"
  | "twitch:events"
  | "twitch:channel-points"
  | "twitch:predictions"
  | "twitch:polls"
  | "twitch:hype-train";

/**
 * Capabilities with something behind them right now — a namespace on `GoofContext` a bundle
 * can actually call. This is what a declaration in `capabilities.ts` may name.
 */
export const IMPLEMENTED_CAPABILITIES: readonly GoofCapability[] = [
  "chat:read",
  "chat:send",
  "pool",
  "tts",
  "llm",
  "audio",
  "twitch:viewers",
  "twitch:events",
];

/**
 * Names held in the union but not yet wired. Reserved so a bundle stored today does not predate
 * them; declaring one is a validation error until a specific goof forces its shape.
 */
export const RESERVED_CAPABILITIES: readonly GoofCapability[] = [
  "twitch:channel-points",
  "twitch:predictions",
  "twitch:polls",
  "twitch:hype-train",
];

export const ALL_CAPABILITIES: readonly GoofCapability[] = [
  ...IMPLEMENTED_CAPABILITIES,
  ...RESERVED_CAPABILITIES,
];

/** An empty array is a meaningful declaration, not a missing one: the bundle declares no capabilities. */
export type GoofCapabilityManifest = GoofCapability[];

export function isGoofCapability(value: unknown): value is GoofCapability {
  return typeof value === "string" && (ALL_CAPABILITIES as readonly string[]).includes(value);
}
