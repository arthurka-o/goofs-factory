import type { JsonValue } from "./json.js";
import type { GoofEvent } from "./logic.js";

/** One assertion on a state path. */
export interface Expectation {
  readonly path: string;
  readonly equals?: JsonValue;
  readonly exists?: boolean;
  readonly gt?: number;
  readonly lt?: number;
}

export interface ScenarioStep {
  /** Advances the simulated clock to this time, running every timer deadline in order first. */
  readonly atMs?: number;
  readonly event?: GoofEvent;
  readonly expect?: readonly Expectation[];
  /** A rendered text cue in this step. Color is #RRGGBB; pop means a scale entrance. */
  readonly visual?: { readonly text: string; readonly color?: string; readonly bar?: boolean; readonly pop?: boolean; readonly large?: boolean };
}

/** An approved scenario with a stable id. */
export interface Scenario {
  readonly id: string;
  readonly description?: string;
  readonly seed?: number;
  readonly steps: readonly ScenarioStep[];
}

export interface ScenarioSuite {
  readonly id: string;
  readonly scenarios: readonly Scenario[];
}

export interface ScenarioResult {
  readonly scenarioId: string;
  readonly ok: boolean;
  readonly failures: readonly string[];
}

/** The simulated host supplies bindings, a seeded clock and random source, and runs timers as the clock advances. */
export interface TestHost {
  readonly seed: number;
  readonly startAtMs: number;
  readonly maxSteps: number;
}

export interface RecordedBindingCall {
  readonly binding: string;
  readonly args: JsonValue;
  readonly atMs: number;
}

export interface TestRunReport {
  readonly scenarioId: string;
  readonly ok: boolean;
  readonly failures: readonly string[];
  readonly calls: readonly RecordedBindingCall[];
  readonly finalState: JsonValue;
}

export function defineScenario(scenario: Scenario): Scenario {
  return scenario;
}

export function defineScenarios(suite: ScenarioSuite): ScenarioSuite {
  return suite;
}

/** Builds an expectation on a state path. */
export function expectState(path: string, equals: JsonValue): Expectation {
  return { path, equals };
}

export function expectGreaterThan(path: string, gt: number): Expectation {
  return { path, gt };
}

export function expectLessThan(path: string, lt: number): Expectation {
  return { path, lt };
}

export function expectExists(path: string, exists: boolean): Expectation {
  return { path, exists };
}
