import type { GoofState } from "./artifacts";
import type { Knowledge } from "./knowledge";
import type { Model } from "./model";
import type { TestRunner } from "./runner";
import type { Store } from "./store";
import type { Approval } from "./tools";

/**
 * The harness: the agent loop that turns a streamer's idea into a running goof.
 *
 * Five phases, one human gate, and a model that has no filesystem and no shell.
 *
 *   brainstorm ──► tests ──► awaiting approval ──► build ──► ready
 *                                       ▲                             │
 *                                       └──────── analyse ◄─────────┘
 *
 * The streamer approves the short document and the behaviour list together, and that
 * is the only gate. Everything else is the harness working, and the streamer can leave
 * and come back.
 *
 * The app owns the seams — the model, the store, the runner, the catalogue and the
 * gate. The harness owns the loop.
 */

/** What the harness is given. */
export interface HarnessDeps {
  model: Model;
  store: Store;
  runner: TestRunner;
  approval: Approval;
  knowledge: Knowledge;
}

/**
 * What the app can do with it.
 *
 * The chat window and the artifacts column are built on this, and nothing else.
 */
export interface Harness {
  /** A new goof. The streamer describes an idea. */
  start(input: { message: string }): Promise<void>;
  /** The streamer says something. */
  say(input: { goofId: string; message: string }): Promise<void>;
  /** The streamer approves the short document and the behaviour list together. */
  approve(input: { goofId: string; versionId: string }): Promise<void>;
  /** Where a goof is — for the artifacts column and the status line. */
  status(goofId: string): Promise<GoofState>;
}

export function createHarness(deps: HarnessDeps): Harness {
  void deps;
  throw new Error("not implemented");
}

export * from "./artifacts";
export * from "./knowledge";
export * from "./model";
export * from "./runner";
export * from "./store";
export * from "./tools";
export * from "./phases";
