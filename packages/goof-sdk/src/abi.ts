/**
 * The integration ABI: what an integration offers a goof, as a versioned table, and the seam the
 * platform dispatches on. One table per integration, owned by the integration's own package.
 *
 * Deliberately not re-exported from `index.ts`: the prompt surface is every declaration the
 * barrel reaches, so anything exported here would be inlined into every generation prompt and
 * importable by every generated bundle.
 */
import type { Unsubscribe } from "./chat";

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
   * The emitted declaration files that describe this namespace to a model, relative to the
   * contract package's source directory: `["twitch.d.ts"]`. `deriveSurface` throws when a name
   * here is one neither contract package emits, so a misspelling cannot silently stop excluding
   * them from a goof that did not pick this integration.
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
 * The capability token one function is charged to: the function's own `capability` when it sets
 * one, and otherwise the integration's id and the first segment of the function's path — so
 * `viewers.current` and `viewers.onChange` are both `twitch:viewers`.
 *
 * The default rule is written here once: `abiCapabilityTokens` and the dispatcher both call it,
 * so the tokens the prompt advertises and the tokens a goof is charged cannot drift.
 */
export function abiCapabilityToken(abi: IntegrationAbi, name: string, fn: AbiFunction): string {
  return fn.capability ?? `${abi.id}:${name.split(".")[0]}`;
}

/** Every capability token this ABI offers, in the order its functions declare them, deduplicated. */
export function abiCapabilityTokens(abi: IntegrationAbi): string[] {
  const tokens: string[] = [];
  for (const [name, fn] of Object.entries(abi.functions)) {
    const token = abiCapabilityToken(abi, name, fn);
    if (!tokens.includes(token)) tokens.push(token);
  }
  return tokens;
}
