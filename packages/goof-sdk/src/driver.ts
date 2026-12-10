/** Do not re-export from `index.ts`: exports here are inlined into every generation prompt and importable by every generated bundle. */
import type { LogLevel } from "./context";
import type { PickedId, TwitchContext } from "./twitch";

/**
 * The dotted path of every function a namespace declares: a member that is itself callable is a
 * leaf, anything else is a namespace to walk into.
 */
export type DeclaredPaths<T> = {
  [K in keyof T & string]: T[K] extends (...args: never[]) => unknown
    ? K
    : T[K] extends object
      ? `${K}.${DeclaredPaths<T[K]>}`
      : never;
}[keyof T & string];

/** The facts the platform reads about a driver. */
export interface DriverInfo<TPath extends string = string> {
  /** The namespace a goof sees: `goof.<id>`. */
  id: PickedId;
  /** What the screen and the prompt call it: `"Twitch"`. */
  label: string;
  /** One sentence for the generation prompt, naming what this driver's reach is. */
  summary: string;
  /** The contract files that declare this driver's namespace. */
  declarations: readonly string[];
  /** The dotted paths of this driver's functions that act in public: posting in the streamer's chat, reading outward, writing anywhere. */
  publicActing: readonly TPath[];
}

/** What the platform hands a driver when it builds it. */
export interface DriverHooks {
  /** Where a driver reports what it cannot do. */
  onLog: (level: LogLevel, message: string) => void;
  /**
   * Wraps a callback the goof wrote and the platform calls, so a handler that throws is
   * contained. `createGoofContext` already has one; it is passed in rather than duplicated.
   */
  guard: <TArgs extends unknown[]>(
    what: string,
    handler: (...args: TArgs) => unknown
  ) => (...args: TArgs) => void;
}

/** A driver: the code that answers when a goof calls, and the namespace it answers through. */
export interface Driver<TContext> {
  readonly context: TContext;
  dispose(): void;
}

export type TwitchDriver = Driver<TwitchContext>;
