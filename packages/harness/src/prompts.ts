/**
 * Unit E. Prompt files are data: one plain-text file per prompt under `prompts/`, with
 * `{{slot}}` placeholders. This module loads them and fills the slots, and nothing else.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Problem, Scenario } from "@goofs/types";
import type { BundleFiles, WorkedExample } from "./ports";
import { formatProblems } from "./problems";

export type PromptName =
  | "system-code"
  | "system-gate"
  | "triage"
  | "scenarios"
  | "triage-scenarios"
  | "tests"
  | "tests-fix"
  | "bundle"
  | "patch"
  | "repair"
  | "changelog"
  | "retry";

/** Every slot a prompt file may reference. Computed, never prose. */
export interface PromptSlots {
  surface: string;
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
  /** Approved sentences with no case named after them, as a list. */
  missing: string;
  feedback: string;
  /** What the model said it did, for the changelog. */
  reply: string;
}

const PROMPTS = fileURLToPath(new URL("../prompts/", import.meta.url));
const templates = new Map<PromptName, string>();

/**
 * Loads `prompts/<name>.md` and fills its placeholders. Throws when the file references a slot
 * that was not supplied, rather than rendering a prompt with a hole in it.
 */
export function renderPrompt(name: PromptName, slots: Partial<PromptSlots>): string {
  let template = templates.get(name);
  if (template === undefined) {
    template = readFileSync(join(PROMPTS, `${name}.md`), "utf8");
    templates.set(name, template);
  }
  // A replacer function, so a slot value containing `$&` is inserted rather than interpreted.
  return template.trim().replace(/\{\{(\w+)\}\}/g, (_match, slot: string) => {
    const value = (slots as Record<string, string | undefined>)[slot];
    if (value === undefined) throw new Error(`Prompt "${name}" needs the slot "${slot}".`);
    return value;
  });
}

/**
 * A numbered list, the way every prompt that shows sentences shows them.
 *
 * Numbered from zero, because that number is the `index` a triage answer names. `outward`
 * sentences are marked: the licence for `chat:send` is a sentence the streamer approved, so the
 * flag travels with the sentence rather than being left to the model's taste. `changed` marks
 * the ones a triage pass is asked to judge.
 */
export function formatScenarios(scenarios: Scenario[], changed?: number[]): string {
  return scenarios
    .map((scenario, index) => {
      const marks: string[] = [];
      if (scenario.outward) marks.push("posts as the streamer");
      if (changed?.includes(index) === true) marks.push("judge this one");
      return `${index}. ${scenario.text}${marks.length > 0 ? `  ← ${marks.join(", ")}` : ""}`;
    })
    .join("\n");
}

/** Every file, fenced and labelled, in a stable order. */
export function formatFiles(files: BundleFiles): string {
  return Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, contents]) => "```ts\n// " + path + "\n" + contents.trim() + "\n```")
    .join("\n\n");
}

/** The worked example: its description, then its files. */
export function formatExample(example: WorkedExample): string {
  return `Asked for: "${example.description}"\n\n${formatFiles(example.files)}`;
}

/**
 * The cold first message of a session: what the goof is for, what it must do, its files as they
 * are, and the message that starts this turn. The files are inlined rather than left for
 * `read_file` so a model can edit without reading first, and the sentences carry the `outward`
 * mark — the licence for `chat:send` travels with the sentence or it does not exist.
 */
export function formatSessionStart(input: {
  description: string;
  scenarios: Scenario[];
  files: BundleFiles;
  message: string;
}): string {
  return [
    `## What this goof is for\n\n"${input.description}"`,
    `## What it must do\n\n${formatScenarios(input.scenarios)}`,
    `## The files as they are\n\n${formatFiles(input.files)}`,
    `## The streamer's message\n\n"${input.message}"`,
  ].join("\n\n");
}

/** Problems as a list, capped. */
export function formatProblemList(problems: Problem[]): string {
  return formatProblems(problems)
    .map((line) => `- ${line}`)
    .join("\n");
}
