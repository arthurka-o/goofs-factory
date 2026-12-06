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

/**
 * Runs a bundle's `logic.test.ts` against the goof it belongs to.
 *
 * The goof under test runs on the **real** `createGoofContext` — the same object construction
 * the runtime performs, with the same registries and the same capability warnings. Only the
 * far ends are stand-ins: chat is a list this file appends to, TTS records instead of
 * synthesizing, and the model answers from the fixture. A harness that reimplemented the
 * context would be testing itself.
 *
 * Nothing here reaches a vendor, so a generated test costs nothing to run and can run in the
 * repair loop as often as the cap allows.
 */

/** The clock every test starts at: 2030-01-01T00:00:00Z, chosen only for being unmistakable. */
export const TEST_EPOCH = 1_893_456_000_000;

export interface GoofTestResult {
  name: string;
  passed: boolean;
  /** Present when it failed: the assertion message, or the error the goof threw. */
  error?: string;
}

export interface RunGoofTestsOptions<TState> {
  /**
   * The compiled bundle's `logic.ts` default export. Typed at the widest platform because the
   * harness always builds a full context (including a simulated `goof.twitch`); a bundle that
   * picked a narrower platform is a subtype and assigns fine.
   */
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
   *
   * For callers that can be killed mid-run. A case that never returns produces no result, so
   * the only record that it was the one running is the announcement made before it started.
   */
  onCaseStart?: (name: string) => void;
}

/**
 * A failed assertion.
 *
 * One class for both paths: the CI harness turns it into a case result, and the runtime's
 * take path recognises it to know the failure has already been reported to the panel. Two
 * classes would mean a take could report a failure CI never saw, or the other way round.
 */
export class AssertionFailed extends Error {}

/**
 * Deep structural equality, written here rather than imported.
 *
 * `node:assert` would do it, but this package is imported by the runtime and by browser view
 * code alike and reaches for no Node built-in anywhere else. The cases a goof's test actually
 * compares are JSON-shaped — state is, by contract — so this handles exactly that.
 *
 * The runtime's take path asserts against the same values CI does, through this same
 * function: one copy, so a take cannot pass here and fail there.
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
 * Waits until the work has stopped, rather than for a fixed number of turns.
 *
 * A handler can start more work — publish, which resolves, which lets a `speak` continue —
 * so draining once is not enough. The cap is a guard against a goof that schedules itself
 * forever.
 *
 * **The two callers want opposite things from the cap**, which is why reaching it is the
 * caller's decision and not this function's:
 *
 * - **CI** (`runGoofTests`): reaching the cap **fails the case**. A goof that never stops
 *   working cannot be asserted on, and passing quietly would send the repair loop looking
 *   for a defect that is not there.
 * - **A live take** (`GoofInstanceRuntime.settleTake`): reaching the cap **gives up quietly**
 *   and the take carries on. Nobody is waiting on a rehearsal for a verdict, and the take is
 *   not what failed — the goof is.
 *
 * That difference is the seam where a take and CI could drift, so it now lives in one place
 * with both policies named, rather than in two copies of the loop.
 *
 * `pending` is read afresh on every round: the runtime's queue is disarmed when the take
 * ends, and a queue that has gone away means there is nothing left to wait for.
 *
 * `check` runs after every round and may return the message the work failed with — CI uses it
 * to fail a case whose pinned answer the goof could never have received.
 *
 * Returns whether the work stopped. `false` means the cap was reached.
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
 * A provider that answers from what the test pinned, and falls back to the fixture.
 *
 * The fallback matters for a call the test did not pin: a goof that calls a model in a path
 * the test did not think about must still get an answer, or the test fails for a reason that
 * has nothing to do with what it was asserting. It must also never, under any circumstance,
 * reach a real vendor — a repair loop running generated tests would be spending on every round.
 *
 * A pin the goof could never have received is not an unpinned call, so it is reported through
 * `onMismatch` and fails the case. Answering it from the fixture instead tells the repair loop
 * a test passed against an answer the goof never saw.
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
  /**
   * The first pin the goof could never have received. Raised by `settle` rather than thrown
   * from the provider, because the context contains a goof's handler: a throw from inside one
   * lands in the log and the case passes.
   */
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
    // A goof talking back is observable through `logs()` only if it logs. Sending is a real
    // capability with no test-visible effect, which is correct: the point of asserting on a
    // goof is what the platform can see, and chat egress leaves the platform.
    sendMessage: async () => {},
  };

  // Installed before the goof's `start` runs, not just around the test case: a timer set during
  // startup is one the test is going to be asserting on. See `timers.ts` for what is and is not
  // faked, and for the one shape of goof that this makes hang rather than wait.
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
    // No `estimateSpeechDurationMs`: the director's own estimate is the one production uses,
    // and under the fake clock it is what keeps a channel occupied for as long as the line
    // would have played — the only way a case can see the drop policy at all.

    // Nothing here is a real overlay, so nothing will ever call `handle.speechEnded` /
    // `handle.audioEnded` on its own — a test using `{ await: true }` would otherwise sit out
    // the full production grace timer in real wall-clock time for every single case. Instead,
    // report each dispatch ended right after the director finishes arming it: a `queueMicrotask`
    // rather than a same-tick call, because both directors call `deliver` *before* they record
    // the id to await, and resolving before that registration would settle nothing.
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
      // A looping clip never ends on its own — real playback only stops it via
      // `goof.audio.stop` or a newer clip on the same control — so simulating an immediate
      // end here would let an awaiting loop resolve a test can never actually reach in
      // production. Non-looping clips have nothing else to wait on, so they resolve now.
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
   * Waits until the goof has stopped working, rather than for a fixed number of turns.
   *
   * The loop itself is {@link settle}, shared with the runtime's take path; what CI adds
   * are the two verdicts the loop leaves to its caller — a pin the goof could never have
   * received fails the case, and a goof that never stops working fails it too, because a
   * goof that cannot be asserted on would send the repair loop looking for a defect that is
   * not there.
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

  // Built at the widest handle — base plus the Twitch steps — because the harness always
  // provides a simulated `goof.twitch`. A case for a goof that did not pick Twitch just never
  // calls them; `GoofTestCase.run`'s parameter type is what gates them per goof.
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
      // Moving the clock is only half of it. A goof that holds a card for five seconds holds it
      // with a `setTimeout`, and the promise it is holding is what the test is waiting on — so
      // the timers that fall inside the window fire here, settled between batches, before the
      // case gets to look.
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
    // Order matters: the shim is the only thing standing between a timer the goof left behind
    // and a case that has not asked for that much time, and `dispose` is what stops the goof
    // doing anything at all. Swapping the globals back first means a `clearTimeout` inside
    // dispose reaches the real one.
    timers.restore();
    handle.dispose();
  }
}
