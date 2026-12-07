import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  extensionForContentType,
  type SynthesisResult,
  type TtsRegistry,
} from "@goofs/tts";
import type { VoiceBinding } from "@goofs/types";

export interface Speech {
  speaker: string;
  audioUrl: string;
  text: string;
  id: string;
}

/** Returning undefined means no binding: the default provider's default voice is used, not a failure. */
export type VoiceResolver = (alias: string | undefined) => VoiceBinding | undefined;

/** Derived from this module's location, not process.cwd(): the audio dir must not depend on how the process was started. */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/**
 * A relative TTS_AUDIO_DIR 500s in res.sendFile, so it anchors to the repo root.
 * Unset or empty means the repo root's data/tts, the dir the web app measures for the cap.
 */
export function ttsAudioDir(): string {
  return resolve(REPO_ROOT, process.env.TTS_AUDIO_DIR || "data/tts");
}

function publicBaseUrl(): string {
  return process.env.RUNTIME_PUBLIC_URL ?? "http://localhost:4001";
}

export async function storeSpeechAudio(result: SynthesisResult): Promise<string> {
  const dir = ttsAudioDir();
  mkdirSync(dir, { recursive: true });
  const name = `${randomUUID()}${extensionForContentType(result.contentType)}`;
  writeFileSync(join(dir, name), result.audio);
  return `${publicBaseUrl()}/tts/${name}`;
}

export interface SpeechUsage {
  characters: number;
  provider: string;
  /** Always concrete, never undefined: an unbound alias leaves the provider billing its own default voice. */
  voiceId: string;
  /** The alias the goof asked for, if any. */
  alias: string | undefined;
}

export interface SpeechDirectorOptions {
  /**
   * Concurrent audio channels. Several voices may legitimately play at once — personas
   * talking over each other, multiple pieces reacting — so this is not 1.
   */
  channels?: number;
  /**
   * Every vendor reachable here. A registry rather than one provider, because the vendor is
   * chosen per spoken line from the voice binding — see `VoiceResolver`.
   */
  registry: TtsRegistry;
  resolveVoice: VoiceResolver;
  deliver: (speech: Speech) => void;
  /** Injectable so tests never touch the filesystem. */
  storeAudio?: (result: SynthesisResult) => Promise<string>;
  /** Deliberately an estimate: holding a channel on a playback-ended signal that may never arrive could silence the stream permanently. */
  estimateDurationMs?: (text: string) => number;
  /** Grace past the estimate for a playback-ended that never comes; resolving early cuts the previous speaker off mid-word. */
  awaitGraceMs?: number;
  /** Metering hook, attributed per instance. Carries the provider, since rates differ. */
  onMetered?: (usage: SpeechUsage) => void;
  /** Lets the panel offer bindings for aliases a goof actually uses. */
  onVoiceRequested?: (alias: string) => void;
  /**
   * Closed-beta spend guard. Fires before each `synthesize`, throws on the streamer's daily
   * token limit. Optional; tests leave it unset.
   */
  onPreCall?: () => void;
  onError?: (err: unknown) => void;
}

const DEFAULT_CHANNELS = 5;
/** Rough speaking pace. Only used for the channel-occupancy estimate above. */
const CHARS_PER_SECOND = 14;

/** How long past the estimate an awaiting caller waits for an end signal that never comes. */
const DEFAULT_AWAIT_GRACE_MS = 5_000;

/** Drop policy: newest-first, one in flight per speaker, backlog discarded — audio arriving late is worse than none. */
export class SpeechDirector {
  private readonly channels: number;
  private readonly storeAudio: (result: SynthesisResult) => Promise<string>;
  private readonly estimateDurationMs: (text: string) => number;
  private readonly awaitGraceMs: number;

  private active = 0;
  private inFlight = new Set<string>();
  /** At most one pending item per speaker — a newer request replaces the older one. */
  private pending = new Map<
    string,
    { text: string; alias?: string; seq: number; settle?: () => void }
  >();
  private seq = 0;
  private timers = new Set<NodeJS.Timeout>();
  /**
   * Dispatched lines someone is waiting on the end of, by speech id. Present only for
   * `{ await: true }` callers — the common path allocates nothing here.
   */
  private awaiting = new Map<string, () => void>();
  private disposed = false;

  constructor(private readonly options: SpeechDirectorOptions) {
    this.channels = options.channels ?? DEFAULT_CHANNELS;
    this.storeAudio = options.storeAudio ?? storeSpeechAudio;
    this.awaitGraceMs = options.awaitGraceMs ?? DEFAULT_AWAIT_GRACE_MS;
    this.estimateDurationMs =
      options.estimateDurationMs ??
      ((text) => Math.ceil((text.length / CHARS_PER_SECOND) * 1000));
  }

  async speak(
    text: string,
    opts?: { as?: string; voice?: string; await?: boolean }
  ): Promise<void> {
    if (this.disposed) return;
    const speaker = opts?.as ?? "default";
    if (opts?.voice) this.options.onVoiceRequested?.(opts.voice);

    // The promise must settle on every path — queued, superseded, dispatched, failed — or it hangs the goof forever.
    let settle: (() => void) | undefined;
    const done = opts?.await
      ? new Promise<void>((resolve) => {
          settle = resolve;
        })
      : undefined;

    if (this.inFlight.has(speaker) || this.active >= this.channels) {
      // Newest-first means whatever this displaces is never going to be spoken. Release
      // whoever was waiting on it here rather than leaving them holding a dropped line.
      this.pending.get(speaker)?.settle?.();
      this.pending.set(speaker, { text, alias: opts?.voice, seq: ++this.seq, settle });
      return done;
    }

    const dispatched = this.run(speaker, text, opts?.voice, settle);
    if (done) {
      await dispatched;
      return done;
    }
    await dispatched;
  }

  /** Unknown ids are ignored, not logged: an id can arrive after its fallback timer fired, after a restart, or from a second Browser Source. */
  speechEnded(speechId: string): void {
    this.awaiting.get(speechId)?.();
  }

  private async run(
    speaker: string,
    text: string,
    alias?: string,
    settle?: () => void
  ): Promise<void> {
    this.inFlight.add(speaker);
    this.active += 1;
    let holding = false;

    try {
      // Both the vendor and the voice are resolved here rather than at queue time, so
      // rebinding either takes effect for anything still waiting.
      const binding = this.options.resolveVoice(alias);
      // An unreachable vendor resolves to the default rather than throwing: a revoked key must cost a different-sounding voice, not a silent stream.
      const provider = this.options.registry.get(binding?.provider);
      const voiceId = binding?.voiceId || undefined;

      this.options.onPreCall?.();
      const result = await provider.synthesize({ text, voiceId });
      const audioUrl = await this.storeAudio(result);

      this.options.onMetered?.({
        characters: text.length,
        // The vendor that actually served this line, which two speakers in one goof may well
        // disagree about — the whole reason this is read per call.
        provider: provider.name,
        // Meter the voice the vendor billed for (provider.defaultVoiceId when the alias is unbound), not the unresolved voiceId.
        voiceId: voiceId ?? provider.defaultVoiceId,
        alias,
      });

      const id = randomUUID();
      if (this.disposed) {
        settle?.();
      } else {
        this.options.deliver({ speaker, audioUrl, text, id });
        if (settle) this.armAwait(id, text, settle);
      }

      holding = true;
      void this.holdChannel(this.estimateDurationMs(text)).then(() => this.release(speaker));
    } catch (err) {
      this.options.onError?.(err);
      // A vendor that failed, a key that was revoked, a disk that was full — none of them are
      // reasons to strand a script walker mid-cast. Nothing was spoken; the line is over.
      settle?.();
    } finally {
      if (!holding) this.release(speaker);
    }
  }

  /** The estimate-plus-grace timeout is the load-bearing half: the overlay's end signal never arrives with no Browser Source open, OBS closed, or after an overlay reload. */
  private armAwait(id: string, text: string, settle: () => void): void {
    const fallback = this.estimateDurationMs(text) + this.awaitGraceMs;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.awaiting.delete(id);
      settle();
    }, fallback);
    timer.unref?.();
    this.timers.add(timer);

    this.awaiting.set(id, () => {
      clearTimeout(timer);
      this.timers.delete(timer);
      this.awaiting.delete(id);
      settle();
    });
  }

  /** Frees the channel. Reached exactly once per run, via the hold or the failure path. */
  private release(speaker: string): void {
    this.inFlight.delete(speaker);
    this.active -= 1;
    this.drain();
  }

  private holdChannel(ms: number): Promise<void> {
    if (ms <= 0 || this.disposed) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        resolve();
      }, ms);
      this.timers.add(timer);
    });
  }

  /** Newest-first: whatever was asked for most recently is what a viewer still expects. */
  private drain(): void {
    if (this.disposed) return;
    while (this.active < this.channels) {
      let bestSpeaker: string | null = null;
      let bestSeq = -1;
      for (const [speaker, item] of this.pending) {
        if (this.inFlight.has(speaker)) continue;
        if (item.seq > bestSeq) {
          bestSeq = item.seq;
          bestSpeaker = speaker;
        }
      }
      if (bestSpeaker === null) return;
      const item = this.pending.get(bestSpeaker)!;
      this.pending.delete(bestSpeaker);
      void this.run(bestSpeaker, item.text, item.alias, item.settle);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();

    // Settle pending and awaiting callers on dispose, or an unresolved promise keeps the instance's cleanup from running.
    for (const item of this.pending.values()) item.settle?.();
    this.pending.clear();
    for (const release of this.awaiting.values()) release();
    this.awaiting.clear();
  }
}
