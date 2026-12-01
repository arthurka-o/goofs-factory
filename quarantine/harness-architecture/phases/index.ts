import type { ToolSet } from "ai";
import type { Goof, GoofState, GoofVersion, Session, TestFailure } from "../artifacts";
import type { Knowledge } from "../knowledge";
import type { Model } from "../model";
import type { TestRunner } from "../runner";
import type { Approval } from "../tools";

export type PhaseName = "brainstorm" | "tests" | "build" | "analyse" | "revise";

/**
 * What a phase is given.
 *
 * The seams the phases use are passed in, not reached for — the harness does not care
 * where the model, the runner or the catalogue come from.
 */
export interface PhaseDeps {
  model: Model;
  runner: TestRunner;
  approval: Approval;
  knowledge: Knowledge;
}

export interface PhaseInput {
  /** The goof, and where it is. */
  goof: Goof;
  /** The open conversation, for the phases that continue one. */
  session?: Session;
  /** What the streamer just said. */
  message?: string;
  /** The failures, for the phase that reads them. */
  failures?: TestFailure[];
}

export interface PhaseResult {
  /** Where the goof is afterwards. */
  state: GoofState;
  /** The version the phase produced, if it produced one. */
  version?: GoofVersion;
  /** What the streamer sees while it runs — the status line. */
  status?: string;
}

/**
 * A phase: one model call with a known shape.
 *
 * The phases are the whole harness. Every one of them has the same three parts — what
 * it carries, what the model may do, and what it produces — and they differ only in
 * shape.
 */
export interface Phase {
  name: PhaseName;
  /**
   * One shot: a prompt in, an artifact out.
   * Conversation: the streamer talks to the model, and the model writes as it goes.
   * Loop: the model has tools and keeps going until a stop condition.
   */
  shape: "one-shot" | "conversation" | "loop";
  /** The tools the model may call. None for a one-shot phase. */
  tools: ToolSet;
  run(input: PhaseInput): Promise<PhaseResult>;
}

export { createBrainstormPhase } from "./brainstorm";
export { createTestsPhase } from "./tests";
export { createBuildPhase } from "./build";
export { createAnalysePhase } from "./analyse";
export { createRevisePhase } from "./revise";
