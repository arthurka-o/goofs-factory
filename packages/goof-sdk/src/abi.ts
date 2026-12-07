/** Do not re-export from `index.ts`: exports here are inlined into every generation prompt and importable by every generated bundle. */
import type { Unsubscribe } from "./chat";

/** call awaits a result, get reads a value synchronously, subscribe registers a handler the integration pushes to. */
export type AbiKind = "call" | "get" | "subscribe";

export interface AbiFunction {
  kind: AbiKind;
  /** Defaults to `${abi.id}:${first path segment}`; set `capability` when several segments share a token, e.g. `stream.status` charges `twitch:events`. */
  capability?: string;
}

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
  /** Insertion order is the order capabilities are listed, so declare functions in the order a reader should meet them. */
  functions: Record<string, AbiFunction>;
  /** `deriveSurface` throws when a name here is emitted by neither contract package, so a misspelling cannot silently drop exclusions. */
  declarations: readonly string[];
}

/** The dispatcher routes only names in `abi.functions`; throwing for any other name is an integration bug, not a goof bug. */
export interface Integration {
  readonly abi: IntegrationAbi;
  call(name: string, args?: Record<string, unknown>): Promise<unknown>;
  get(name: string): unknown;
  subscribe(name: string, handler: (payload: unknown) => void): Unsubscribe;
  dispose(): void;
}

/** A function's token is its `capability` when set, otherwise `${abi.id}:${first path segment}`; `viewers.current` and `viewers.onChange` are both `twitch:viewers`. */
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
