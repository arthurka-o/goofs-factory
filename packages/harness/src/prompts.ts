/**
 * Unit E. Prompt files are data: one plain-text file per prompt under `prompts/`, with
 * `{{slot}}` placeholders. This module loads them and fills the slots, and nothing else.
 */
import type { Problem, Scenario } from "@goofs/types";
import type { BundleFiles, WorkedExample } from "./ports";

export type PromptName =
  | "system-code"
  | "system-gate"
  | "triage"
  | "scenarios"
  | "triage-scenarios"
  | "tests"
  | "bundle"
  | "patch"
  | "repair"
  | "changelog"
  | "retry";

/** Every slot a prompt file may reference. Computed, never prose. */
export interface PromptSlots {
  surface: string;
  sdk_index: string;
  testing_surface: string;
  capabilities: string;
  controls: string;
  platforms: string;
  example: string;
  description: string;
  scenarios: string;
  tests: string;
  files: string;
  problems: string;
  feedback: string;
}

/**
 * Loads `prompts/<name>.md` and fills its placeholders. Throws when the file references a slot
 * that was not supplied, rather than rendering a prompt with a hole in it.
 */
export function renderPrompt(_name: PromptName, _slots: Partial<PromptSlots>): string {
  throw new Error("not implemented");
}

/** A numbered list, the way every prompt that shows sentences shows them. */
export function formatScenarios(_scenarios: Scenario[]): string {
  throw new Error("not implemented");
}

/** Every file, fenced and labelled, in a stable order. */
export function formatFiles(_files: BundleFiles): string {
  throw new Error("not implemented");
}

/** The worked example: its description, then its files. */
export function formatExample(_example: WorkedExample): string {
  throw new Error("not implemented");
}

/** Problems as a list, capped. */
export function formatProblemList(_problems: Problem[]): string {
  throw new Error("not implemented");
}
