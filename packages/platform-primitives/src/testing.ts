import { createFixtureProvider, type LlmProvider } from "@goofs/llm";
import type {
  ChatMessage,
  ChatSource,
  ControlValue,
  GoofCapability,
  GoofStart,
  GoofTest,
  GoofTestCase,
  PlatformId,
  PlayedClip,
  TwitchTestSteps,
  Unsubscribe,
} from "@goofs/goof-sdk";
import type { TtsProvider, TtsRegistry } from "@goofs/tts";
import { SimulatedTwitchSource } from "@goofs/twitch";
import { createGoofContext } from "./context";
import { TestTimers } from "./timers";

/** Nothing here reaches a vendor, so a generated test costs nothing to run and can run in the repair loop as often as the cap allows. */
export const TEST_EPOCH = 1_893_456_000_000;

export interface GoofTestResult {
  name: string;
  passed: boolean;
  /** Present when it failed: the assertion message, or the error the goof threw. */
  error?: string;
}

export interface RunGoofTestsOptions<TState> {
  /** The harness always builds a full context, including a simulated `goof.twitch`; a bundle typed to a narrower platform still assigns here. */
  start: GoofStart<TState, PlatformId>;
  /** Its `state.ts` initial state. Each case starts from a fresh copy. */
  initialState: TState;
  cases: GoofTestCase<TState, PlatformId>[];
  /**
   * What the bundle's `capabilities.ts` declared. Absent means "assume everything", as it does
   * for the context itself: a run with no bundle behind it has nothing to have declared.
   */
  capabilities?: readonly GoofCapability[];
  /**
   * Called as each case begins, before the goof's `start` runs for it.
   * A case that never returns produces no result, so `onCaseStart` is the only record it ran.
   */
  onCaseStart?: (name: string) => void;
}

/**
 * The CI harness turns it into a case result; the runtime's take path recognises it as already reported.
 * One class, so a take cannot report a failure CI never saw.
 */
export class AssertionFailed extends Error {}

/**
 * Compares JSON-shaped values by contract; `Map` and `Date` are not compared by value.
 * This package imports no Node built-ins: browser view code imports it too.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;

  const aKeys = Object.keys(a as object);
  const bKeys = Object.keys(b as object);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(b, key) &&
      deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])
  );
}

/**
 * How a value reads inside a failure message: JSON, cut off so a whole state's worth of it
 * cannot bury the sentence that failed.
 */
export function show(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** How many rounds of draining the settle loop will do before it gives up. */
const SETTLE_ROUNDS = 50;

/**
 * Reaching the cap is the caller's decision: CI fails the case, a live take gives up quietly.
 * `check` runs after every round; `settle` returns `false` when the cap is reached.
 */
export async function settle(
  pending: () => Promise<unknown>[] | null,
  check?: () => string | undefined
): Promise<boolean> {
  for (let round = 0; round < SETTLE_ROUNDS; round++) {
    const queue = pending();
    if (!queue) return true;
    const inflight = queue.splice(0);
    await Promise.all(inflight);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const failure = check?.();
    if (failure !== undefined) throw new AssertionFailed(failure);
    if (inflight.length === 0 && queue.length === 0) return true;
  }
  return false;
}

/**
 * mulberry32. Small, seeded, and good enough for deciding which viewer gets spotlighted —
 * which is the whole of what a goof asks randomness for.
 */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const recordingTtsProvider: TtsProvider = {
  name: "test",
  audible: false,
  defaultVoiceId: "test-voice",
  synthesize: async () => ({ audio: new Uint8Array([0]), contentType: "audio/wav" }),
};

const ttsRegistry: TtsRegistry = {
  default: recordingTtsProvider,
  available: [recordingTtsProvider],
  get: () => recordingTtsProvider,
};

/**
 * Never reaches a vendor: unpinned calls fall back to the fixture, so a generated test costs nothing.
 * A pin the goof could never have received fails the case through `onMismatch`.
 */
function stubLlm(
  queue: (string | object)[],
  onMismatch: (message: string) => void
): LlmProvider {
  const fixture = createFixtureProvider();

  return {
    name: "test",
    real: false,
    model: "test",

    async generateText(opts) {
      const next = queue.shift();
      if (next === undefined) return fixture.generateText(opts);
      if (typeof next !== "string") {
        onMismatch(`Pinned llm answer is an object, and the goof asked for text: ${show(next)}`);
        return fixture.generateText(opts);
      }
      return {
        text: next,
        usage: { provider: "test", model: "test", inputTokens: 0, outputTokens: 0 },
      };
    },

    async generateObject(opts) {
      const next = queue.shift();
      if (next === undefined) return fixture.generateObject(opts);
      if (typeof next === "string") {
        onMismatch(`Pinned llm answer is text, and the goof asked for an object: ${show(next)}`);
        return fixture.generateObject(opts);
      }
      // Parsed against the goof's own declared shape, so a test that pins an answer the
      // goof could never have received fails here rather than three layers into the goof.
      const parsed = opts.schema.safeParse(next);
      if (!parsed.success) {
        onMismatch(`Pinned llm answer does not fit the shape the goof asked for: ${show(next)}`);
        return fixture.generateObject(opts);
      }
      return {
        object: parsed.data,
        usage: { provider: "test", model: "test", inputTokens: 0, outputTokens: 0 },
      };
    },
  };
}

/** One viewer per name, stable across every message they send, as a real chat source is. */
function chatMessage(from: string, text: string, at: number, sequence: number): ChatMessage {
  return {
    id: `test-msg-${sequence}`,
    userId: `test-user-${from}`,
    userLogin: from,
    displayName: from,
    text,
    timestamp: new Date(at).toISOString(),
    source: { id: "test", label: "Test" },
  };
}

export async function runGoofTests<TState>(
  options: RunGoofTestsOptions<TState>
): Promise<GoofTestResult[]> {
  const results: GoofTestResult[] = [];

  for (const testCase of options.cases) {
    options.onCaseStart?.(testCase.name);
    results.push(await runOne(testCase, options));
  }

  return results;
}

async function runOne<TState>(
  testCase: GoofTestCase<TState, PlatformId>,
  options: RunGoofTestsOptions<TState>
): Promise<GoofTestResult> {
  const pending: Promise<unknown>[] = [];
  const logs: { level: string; message: string }[] = [];
  const spoken: { text: string; as: string }[] = [];
  const played: PlayedClip[] = [];
  const audioStopped: string[] = [];
  /** The most recent clip id dispatched per control, so a `goof.audio.stop` can resolve an
   *  awaiting loop the same way the real overlay's channel teardown does. */
  const lastClipId = new Map<string, string>();
  const llmQueue: (string | object)[] = [];
  /** A throw from inside the provider lands in the log and the case passes, so mismatches are raised by `settle` instead. */
  let badPin: string | undefined;
  const chatHandlers = new Set<(msg: ChatMessage) => void>();

  // Always present, so a goof that picked Twitch runs against a real (simulated) source rather
  // than the logged-no-op path. A goof that did not pick Twitch simply never touches it.
  const twitch = new SimulatedTwitchSource({ source: { id: "twitch", label: "Twitch" } });

  let clock = TEST_EPOCH;
  let draws: number[] = [];
  let drawIndex = 0;
  const fallbackRandom = seededRandom(0x60f5);
  let state = structuredClone(options.initialState);
  let sequence = 0;

  const chat: ChatSource = {
    onMessage(handler): Unsubscribe {
      chatHandlers.add(handler);
      return () => chatHandlers.delete(handler);
    },
    // Chat sends have no test-visible effect; the only record of what the goof said is `logs()`.
    sendMessage: async () => {},
  };

  // Timers are installed before the goof's `start` runs, so a timer set during startup is asserted on.
  // `timers.ts` documents the one goof shape this makes hang rather than wait.
  const timers = new TestTimers({ now: () => clock });
  timers.install();

  const handle = createGoofContext<TState>({
    chat,
    twitch,
    llm: stubLlm(llmQueue, (message) => {
      badPin ??= message;
    }),
    initialState: state,
    controlValues: {},
    restoredPool: {},
    ttsRegistry,
    voiceBindings: () => ({}),
    capabilities: options.capabilities,
    random: () => {
      if (draws.length === 0) return fallbackRandom();
      const value = draws[drawIndex % draws.length];
      drawIndex++;
      return value;
    },
    now: () => clock,
    storeAudio: async () => "test://audio",
    // Ends are reported on a `queueMicrotask`: both directors record the awaited id after `deliver`, so a same-tick resolve settles nothing.
    onPending: (work) => pending.push(work),
    onStateChange: (next) => {
      state = next;
    },
    onControlsChange: () => {},
    onControlValuesChange: () => {},
    onPoolChange: () => {},
    onSpeech: (speech) => {
      spoken.push({ text: speech.text, as: speech.speaker });
      queueMicrotask(() => handle.speechEnded(speech.id));
    },
    onAudio: (clip) => {
      played.push({
        controlId: clip.controlId,
        ...(clip.gain === undefined ? {} : { gain: clip.gain }),
        ...(clip.loop ? { loop: true } : {}),
      });
      lastClipId.set(clip.controlId, clip.id);
      // A looping clip never ends on its own: only `goof.audio.stop` or a newer clip stops it.
      // An awaiting loop never resolves in production, so no end is simulated for it.
      if (!clip.loop) queueMicrotask(() => handle.audioEnded(clip.id));
    },
    onAudioStop: (controlId) => {
      audioStopped.push(controlId);
      const id = lastClipId.get(controlId);
      if (id) queueMicrotask(() => handle.audioEnded(id));
    },
    onLog: (level, message) => logs.push({ level, message }),
  });

  /**
   * A pin the goof could never have received fails the case.
   * A goof that never stops working also fails the case.
   */
  async function settleCase(): Promise<void> {
    const stopped = await settle(
      () => pending,
      () => (badPin ? badPin : undefined)
    );
    if (!stopped) {
      throw new AssertionFailed(
        `The goof never stopped working: it was still starting new work after ${SETTLE_ROUNDS} rounds of settling.`
      );
    }
  }

  // The handle is typed widest, with Twitch steps; per-goof gating of those steps is done by `GoofTestCase.run`'s parameter type.
  const test: GoofTest<TState> & TwitchTestSteps = {
    state: () => state,
    controls: () => handle.currentControls(),
    logs: () => logs.map((entry) => ({ ...entry })),
    spoken: () => spoken.map((line) => ({ ...line })),
    played: () => played.map((clip) => ({ ...clip })),
    audioStopped: () => [...audioStopped],
    pool: () => handle.currentPool(),

    async press(controlId: string, value: ControlValue = null) {
      const handled = handle.dispatchControl(controlId, value);
      await settleCase();
      return handled;
    },

    async say(text: string, from = "test_viewer") {
      const message = chatMessage(from, text, clock, sequence++);
      for (const handler of chatHandlers) handler(message);
      await settleCase();
    },

    random(values: number[]) {
      draws = [...values];
      drawIndex = 0;
    },

    llm(answers: (string | object)[]) {
      llmQueue.length = 0;
      llmQueue.push(...answers);
    },

    async setViewers(count: number | null) {
      twitch.setViewers(count);
      await settleCase();
    },
    async raid(opts: { from?: string; viewers: number }) {
      twitch.raid(opts);
      await settleCase();
    },
    async follow(from?: string) {
      twitch.follow(from);
      await settleCase();
    },
    async sub(opts: { from?: string; tier?: 1 | 2 | 3; gifted?: boolean } = {}) {
      twitch.subscribe(opts);
      await settleCase();
    },
    async resub(
      opts: { from?: string; tier?: 1 | 2 | 3; cumulativeMonths?: number; message?: string } = {}
    ) {
      twitch.resub(opts);
      await settleCase();
    },
    async gift(opts: { gifter?: string | null; tier?: 1 | 2 | 3; total?: number } = {}) {
      twitch.gift(opts);
      await settleCase();
    },
    async cheer(opts: { user?: string | null; bits: number; message?: string }) {
      twitch.cheer(opts);
      await settleCase();
    },
    async streamOnline() {
      twitch.streamOnline();
      await settleCase();
    },
    async streamOffline() {
      twitch.streamOffline();
      await settleCase();
    },

    async advance(ms: number) {
      clock += ms;
      // Timers that fall inside the advanced window are fired and settled between batches, before the case observes state.
      await timers.fireDue(settleCase);
      await settleCase();
    },

    // A pacing marker for a live take. Nothing to do here: a case under CI has already settled
    // after its last action, and a beat asserts nothing.
    async beat() {},

    assert(condition: boolean, message: string) {
      if (!condition) throw new AssertionFailed(message);
    },

    assertEqual(actual: unknown, expected: unknown, message?: string) {
      if (deepEqual(actual, expected)) return;
      throw new AssertionFailed(
        `${message ?? "not equal"}\n  actual:   ${show(actual)}\n  expected: ${show(expected)}`
      );
    },
  };

  try {
    const cleanup = await options.start(handle.context);
    try {
      await settleCase();
      await testCase.run(test);
      // A pin can also be spent by work no action is waiting on, so the last word is here.
      if (badPin) throw new AssertionFailed(badPin);
      return { name: testCase.name, passed: true };
    } finally {
      // Both paths: a goof that fails its own test still has to release what it opened.
      if (typeof cleanup === "function") cleanup();
    }
  } catch (err) {
    return {
      name: testCase.name,
      passed: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    // Restore the timer shim before `dispose`: a `clearTimeout` inside dispose must reach the real one.
    timers.restore();
    handle.dispose();
  }
}
