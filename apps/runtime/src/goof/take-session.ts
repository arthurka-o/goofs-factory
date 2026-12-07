import type { GenerateObjectOptions, GenerateTextOptions, LlmProvider } from "@goofs/llm";
import { settle } from "@goofs/platform-primitives";
import type {
  ControlDescriptor,
  ControlValue,
  GoofTestCase,
  PlatformId,
  PlayedClip,
  Viewer,
} from "@goofs/goof-sdk";

export interface TakeSessionHost {
  /** The instance's current goof state — what a case's `test.state()` reads. */
  liveState(): unknown;
  /** The instance's current control descriptors — what a case's `test.controls()` reads. */
  liveControls(): ControlDescriptor[];
  /** The live registry's pool — what a case's `test.pool()` reads. */
  livePool(): Record<string, Viewer[]>;
  /** The instance's recent log lines — what a case's `test.logs()` reads. */
  liveLogs(): { level: string; message: string }[];
  /** The instance's real control values, as they are right now. */
  liveControlValues(): Record<string, ControlValue>;
}

export class TakeSession {
  private clockOffsetMs = 0;
  private pinnedDraws: number[] | null = null;
  private pinnedDrawIndex = 0;
  private pinnedLlm: (string | object)[] | null = null;
  private takeSpoken: { text: string; as: string }[] | null = null;
  private takePlayed: PlayedClip[] | null = null;
  private takeAudioStopped: string[] | null = null;
  private takePending: Promise<unknown>[] | null = null;
  /** Snapshots the instance's real control values when a take starts; `end()` hands them back for restore, so a rehearsal cannot leave a streamer's settings overwritten. */
  private takeControlValuesBefore: Record<string, ControlValue> | null = null;

  constructor(
    private readonly host: TakeSessionHost,
    private readonly cases: GoofTestCase<unknown, PlatformId>[]
  ) {}

  /** This goof's `logic.test.ts` cases, in bundle order — the takes the panel can play. */
  takeCases(): GoofTestCase<unknown, PlatformId>[] {
    return this.cases;
  }

  /** Pool comes from the live registry, not the persisted snapshot: the snapshot lists a command only after someone joins, and a take must produce that first join. */
  currentState(): unknown {
    return this.host.liveState();
  }
  currentControls(): ControlDescriptor[] {
    return this.host.liveControls();
  }
  currentPool(): Record<string, Viewer[]> {
    return this.host.livePool();
  }
  recentLogs(): { level: string; message: string }[] {
    return this.host.liveLogs();
  }

  /** Arm take mode: start collecting spoken/played lines, clock and draws back to a base. */
  begin(): void {
    this.clockOffsetMs = 0;
    this.pinnedDraws = null;
    this.pinnedDrawIndex = 0;
    this.pinnedLlm = null;
    this.takeSpoken = [];
    this.takePlayed = [];
    this.takeAudioStopped = [];
    this.takePending = [];
    // Snapshot taken after the caller's `resetState()`, which resets goof state but never control values, so these are still the instance's real settings.
    this.takeControlValuesBefore = { ...this.host.liveControlValues() };
  }

  end(): Record<string, ControlValue> | null {
    this.clockOffsetMs = 0;
    this.pinnedDraws = null;
    this.pinnedLlm = null;
    this.takeSpoken = null;
    this.takePlayed = null;
    this.takeAudioStopped = null;
    this.takePending = null;

    if (!this.takeControlValuesBefore) return null;
    const restored = this.takeControlValuesBefore;
    this.takeControlValuesBefore = null;
    return restored;
  }

  /** Same drain loop as CI, but at the cap it gives up quietly instead of failing the case — a rehearsal has no failure to report. */
  async settle(): Promise<void> {
    await settle(() => this.takePending);
  }

  advanceClock(ms: number): void {
    this.clockOffsetMs += ms;
  }
  pinRandom(values: number[]): void {
    this.pinnedDraws = [...values];
    this.pinnedDrawIndex = 0;
  }
  pinLlm(answers: (string | object)[]): void {
    this.pinnedLlm = [...answers];
  }
  spokenLines(): { text: string; as: string }[] {
    return this.takeSpoken ? this.takeSpoken.map((line) => ({ ...line })) : [];
  }
  playedClips(): PlayedClip[] {
    return this.takePlayed ? this.takePlayed.map((clip) => ({ ...clip })) : [];
  }
  audioStops(): string[] {
    return this.takeAudioStopped ? [...this.takeAudioStopped] : [];
  }

  now(): number {
    return Date.now() + this.clockOffsetMs;
  }

  /** What `goof.random()` returns: the case's pinned draws while a take is playing. */
  random(): number {
    const pinned = this.pinnedDraws;
    if (pinned && pinned.length > 0) {
      const value = pinned[this.pinnedDrawIndex % pinned.length];
      this.pinnedDrawIndex += 1;
      return value;
    }
    return Math.random();
  }

  /** Collect a spoken line for the case's `spoken()`. */
  collectSpeech(text: string, as: string): void {
    if (this.takeSpoken) this.takeSpoken.push({ text, as });
  }

  /** Collect a played clip for the case's `played()`. */
  collectClip(clip: { controlId: string; gain?: number; loop?: boolean }): void {
    if (!this.takePlayed) return;
    this.takePlayed.push({
      controlId: clip.controlId,
      ...(clip.gain === undefined ? {} : { gain: clip.gain }),
      ...(clip.loop ? { loop: true } : {}),
    });
  }

  /** Collect a stopped clip for the case's `audioStopped()`. */
  collectAudioStop(controlId: string): void {
    if (this.takeAudioStopped) this.takeAudioStopped.push(controlId);
  }

  /** Promises pushed here must already be wrapped and rejection-safe; `settle` waits on them as they are. */
  trackPending(work: Promise<unknown>): void {
    if (this.takePending) this.takePending.push(work);
  }

  /** The queue a pinned llm answer is taken from. `null` outside a take. */
  pinnedLlmQueue(): (string | object)[] | null {
    return this.pinnedLlm;
  }
}

/** With the pinned queue empty or exhausted, model calls fall back to the real provider, not the test fixture. */
export function pinnableLlm(
  base: LlmProvider,
  getPinned: () => (string | object)[] | null
): LlmProvider {
  return {
    name: base.name,
    real: base.real,
    model: base.model,

    async generateText(opts: GenerateTextOptions) {
      const queue = getPinned();
      const next = queue?.[0];
      if (typeof next === "string") {
        queue!.shift();
        return {
          text: next,
          usage: { provider: "take", model: "take", inputTokens: 0, outputTokens: 0 },
        };
      }
      return base.generateText(opts);
    },

    async generateObject<T>(opts: GenerateObjectOptions<T>) {
      const queue = getPinned();
      const next = queue?.[0];
      if (next !== undefined && typeof next !== "string") {
        const parsed = opts.schema.safeParse(next);
        if (!parsed.success) {
          throw new Error(
            `Take pinned an llm answer that does not fit the shape the goof asked for`
          );
        }
        queue!.shift();
        return {
          object: parsed.data,
          usage: { provider: "take", model: "take", inputTokens: 0, outputTokens: 0 },
        };
      }
      return base.generateObject(opts);
    },
  };
}
