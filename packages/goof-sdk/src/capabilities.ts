import type { Unsubscribe } from "./chat";

/**
 * What a bundle declares it will reach for.
 *
 * The declaration exists because `GoofContext` hands every goof every capability. Bingo — the
 * goof that exists specifically to prove the platform assumes nothing about what a goof
 * consumes — is handed a working `llm.complete()` and `tts.speak()`. The contract harness
 * asserts bingo doesn't call them; nothing *prevents* it. That is an assertion about a
 * fixture's behaviour, not a property of the platform, and a declaration is what turns the
 * one into the other.
 *
 * Only capabilities with **external reach or metered cost** are declarable. `state`,
 * `controls` and `log` are universal, free, and always present; declaring them would be
 * ceremony that every bundle repeats and nobody reads.
 *
 * **Platform reach is per-platform, under a `twitch:` prefix.** The reserved single `stats`
 * token — which the contract dry-run found could only ever be `[]` for a viewer-count goof,
 * i.e. the exact opposite of the truth — was replaced with tokens named for the platform the
 * reach belongs to. `twitch:viewers` (the polled count) and `twitch:events`
 * (raid / follow / sub / gift / resub / cheer, and stream online/offline) are **implemented**:
 * they have `goof.twitch.viewers` and `goof.twitch.events` / `goof.twitch.stream` behind them.
 * `twitch:channel-points`, `twitch:predictions`, `twitch:polls` and `twitch:hype-train` are
 * **reserved** — the names are in the union so a bundle stored now does not predate them, but
 * there is no namespace yet and `capabilities.ts` declaring one is a validation error until a
 * specific goof forces each shape. A `twitch:*` token is only valid at all for a goof that
 * picked Twitch as its platform.
 *
 * **Reading chat and writing to it are separate capabilities**, and the asymmetry is the point.
 * `chat:read` observes; `chat:send` posts into the streamer's channel *under the streamer's own
 * account*, where viewers cannot tell it from something the streamer typed. Those are different
 * kinds of act, and a single `chat` token said only "this goof is chat-shaped" — a passive
 * reader and a goof that talks in your name declared themselves identically.
 *
 * It came up the first time a real streamer watched a real goof announce a pick in their own
 * chat and asked why it was speaking for them. The honest answer was that nothing had ever
 * asked them, and nothing could have: the declaration had no way to say it. Splitting the token
 * is what lets the creation flow put "it will post in your chat" in front of a streamer as a
 * sentence they can delete.
 *
 * Note what this does *not* yet do. `useCapability` warns; it does not block, and the manifest
 * is the bundle's own declaration rather than a grant the streamer issues. So the split buys
 * honesty — a goof that posts must now say so — not enforcement. A streamer-side grant is the
 * follow-up, and it is a bigger change than this one: it needs somewhere for the grant to live
 * and a decision about what a withheld capability does at the call site.
 *
 * **`audio` is the same asymmetry as chat, one namespace over.** Pressing an `audio` control is
 * not a reach — the soundboard declares nothing and is right to (see {@link
 * GoofCapabilityManifest}). But a goof that decides *itself* to play a clip — a fanfare on a
 * pick, a sting on a board reset — is acting on its own initiative through `goof.audio.play`,
 * and that is a different act even though it costs nothing and reaches no third party. The
 * declaration is what tells a streamer reading step 4 that the goof makes noise on its own.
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

/**
 * A bundle's `capabilities.ts` export, matching the shape of the other bundle files —
 * `state.ts` exports `initialState`, `controls.ts` exports `controls`, `logic.ts`
 * default-exports `start`.
 *
 * An empty array is a meaningful declaration, not a missing one: it is bingo's sharpest
 * property stated in a form the platform can read.
 */
export type GoofCapabilityManifest = GoofCapability[];

export function isGoofCapability(value: unknown): value is GoofCapability {
  return typeof value === "string" && (ALL_CAPABILITIES as readonly string[]).includes(value);
}

/* --------------------------------------------------------------------------------------- */
/* The integration ABI                                                                       */
/*                                                                                          */
/* The other half of this file. A bundle declares the capabilities it reaches for; an        */
/* integration declares the functions it offers, in a table the platform can dispatch on     */
/* without naming the integration. One table per integration, versioned, owned by the        */
/* integration's own package.                                                                */
/* --------------------------------------------------------------------------------------- */

/**
 * How a goof reaches one function an integration exposes.
 *
 * - `call` — the goof asks and awaits a result: `goof.tts.speak("…")`.
 * - `get` — the goof reads a value synchronously: `goof.twitch.viewers.current()`.
 * - `subscribe` — the integration pushes to a handler the goof registers, and the handler
 *   may return an unsubscribe.
 */
export type AbiKind = "call" | "get" | "subscribe";

export interface AbiFunction {
  kind: AbiKind;
  /**
   * The capability token a call is charged to. Defaults to `` `${abi.id}:${first path segment}` ``,
   * which is right when one namespace segment is one capability. Set it when several segments
   * share a token — `stream.status` is charged to `twitch:events`, not to a `twitch:stream`
   * nothing declares.
   */
  capability?: string;
  /** True when a call reaches a vendor or a third party and may be billed. */
  metered?: boolean;
}

/**
 * One integration's whole offer to a goof, as data.
 *
 * The declarations an ABI points at are authored TypeScript, not data: the generation prompt
 * shows them to a model and the bundle typecheck compiles against them, and both need real
 * signatures with their doc comments. This table is the machine-readable half — which functions
 * exist, how each is reached, and which capability each is charged to — and it is the only
 * thing the runtime and the prompt builder read.
 */
export interface IntegrationAbi {
  /** The namespace a goof sees, `goof.<id>`, and the prefix of every capability token. */
  id: string;
  /** Bumped whenever a function is removed or its kind changes. */
  version: number;
  /** What the describe screen and the prompt call it: `"Twitch"`. */
  label: string;
  /**
   * One sentence for the generation prompt, in the platform's voice, naming what this
   * integration's reach is. Rendered after `This goof targets <label>.`.
   */
  summary: string;
  /**
   * Every function this integration exposes, keyed by its dotted path inside the namespace:
   * `"viewers.current"`, `"events.onRaid"`. Insertion order is the order capabilities are
   * listed in, so declare them in the order a reader should meet them.
   */
  functions: Record<string, AbiFunction>;
  /**
   * The declaration files that describe this namespace to a model, named the way the surface
   * builder reads them — relative to the package's source directory, both the `.ts` and the
   * emitted `.d.ts`: `["twitch.ts", "twitch.d.ts"]`.
   */
  declarations: readonly string[];
}

/**
 * What an integration package hands the platform: its ABI, and an implementation that answers
 * by function name. The platform never branches on `abi.id`.
 *
 * Every method takes the dotted function name from `abi.functions`. An implementation answers
 * for every name in its own table and throws for anything else — the dispatcher only routes
 * names the table declares, so a throw here is a bug in the integration, not in a goof.
 */
export interface Integration {
  readonly abi: IntegrationAbi;
  call(name: string, args?: Record<string, unknown>): Promise<unknown>;
  get(name: string): unknown;
  subscribe(name: string, handler: (payload: unknown) => void): Unsubscribe;
  dispose(): void;
}

/**
 * Every capability token this ABI offers, in the order its functions declare them, deduplicated.
 *
 * The default token is the integration's id and the first segment of the function's path, so
 * `viewers.current` and `viewers.onChange` are both `twitch:viewers`. `capability` on a function
 * overrides it.
 */
export function abiCapabilityTokens(abi: IntegrationAbi): string[] {
  const tokens: string[] = [];
  for (const [name, fn] of Object.entries(abi.functions)) {
    const token = fn.capability ?? `${abi.id}:${name.split(".")[0]}`;
    if (!tokens.includes(token)) tokens.push(token);
  }
  return tokens;
}
