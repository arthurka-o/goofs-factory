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
  /**
   * Correlates this line with the `speechEnded` the overlay sends back. Generated per
   * dispatch rather than per `speak()` call, so a line that is superseded before it is ever
   * synthesized never had an id to report.
   */
  id: string;
}

/**
 * Maps a goof's voice **alias** to the vendor and voice bound to that role.
 *
 * Returning undefined means "no binding" — the default provider's default voice is used
 * rather than the call failing, because a goof naming a voice nobody has bound yet is a
 * configuration gap, not an error worth silencing a stream over.
 *
 * It resolves a *vendor* as well as a voice because that is the unit of the judgement: which
 * provider is worth paying for differs per role, not per deployment.
 */
export type VoiceResolver = (alias: string | undefined) => VoiceBinding | undefined;

/**
 * Reads both the current binding shape and the bare voice id strings written before a binding
 * carried its vendor. A legacy string meant "the deployment's provider, this voice", and the
 * deployment's provider is exactly what `defaultProvider` still is — so the old meaning is
 * preserved rather than guessed at.
 *
 * At the read boundary rather than in a data migration because the column is JSON: the shape
 * changed with no DDL, and bindings rewrite themselves the first time a streamer saves.
 */
export function normalizeVoiceBindings(
  stored: Record<string, VoiceBinding | string> | null | undefined,
  defaultProvider: string
): Record<string, VoiceBinding> {
  const out: Record<string, VoiceBinding> = {};
  for (const [alias, value] of Object.entries(stored ?? {})) {
    out[alias] =
      typeof value === "string"
        ? { provider: defaultProvider, voiceId: value }
        : { provider: value.provider, voiceId: value.voiceId };
  }
  return out;
}

/**
 * The repo root, from this file's own location — `packages/platform-primitives/src` is three
 * levels below it — and not from `process.cwd()`.
 *
 * The processes that load this package run from their own app directory, and the directory
 * the platform keeps its TTS audio in must not depend on how a process was started: the same
 * platform, launched two ways, would keep two caches and measure neither.
 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/**
 * The one derivation of the TTS audio directory.
 *
 * `TTS_AUDIO_DIR` may be relative — the root `.env` ships `./data/tts` — and a relative path
 * reaches `res.sendFile` as a 500 ("path must be absolute") rather than as a wrong-but-working
 * directory, so the failure lands on the streamer as audio that never arrives. A relative value
 * is therefore anchored to the repo root, which is where the `.env` that sets it lives and the
 * only base a relative path in it can mean.
 *
 * Unset means the repo root's `data/tts`. That is the directory the web app measures for the
 * platform storage total, so a second derivation of it would leave the cap counting bytes that
 * are not there while the runtime writes into a directory nobody looks at. An empty value is a
 * misconfiguration, not an instruction to write into the repo root.
 */
export function ttsAudioDir(): string {
  return resolve(REPO_ROOT, process.env.TTS_AUDIO_DIR || "data/tts");
}

function publicBaseUrl(): string {
  return process.env.RUNTIME_PUBLIC_URL ?? "http://localhost:4001";
}

/**
 * Storage is the platform's, not a provider's. Every provider hands back bytes and a content
 * type; writing them somewhere the overlay can fetch is one implementation shared by all of
 * them, and it means adding a provider never means reimplementing file handling.
 */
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
  /**
   * The provider-specific voice actually used — **always concrete, never undefined.**
   *
   * An unbound alias resolves to no voice and the provider falls back to its own default,
   * which is right for synthesis and wrong for a usage record: the vendor still billed a
   * specific voice, and vendors do not price their voice tiers alike. Recording "the default"
   * would leave the row unpriceable, and resolving it later cannot work either, since the
   * default is configuration that moves.
   */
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
  /**
   * How long a channel stays occupied after delivery, estimated from length.
   *
   * Still an estimate even though the overlay now reports playback-ended, and deliberately
   * so: the channel budget is a *liveness* mechanism, and holding a channel on a signal that
   * may never arrive — no Browser Source open, OBS not running, the page reloading — would
   * let a stream go permanently quiet. The real signal is used where a stall is safe (an
   * awaiting caller, which also has this estimate as its fallback) and not where it isn't.
   */
  estimateDurationMs?: (text: string) => number;
  /**
   * How long past the estimate an awaiting caller waits for a playback-ended that never
   * comes. Generous, because it is a backstop and not a schedule — being late by a few
   * seconds is survivable, resolving early cuts the previous speaker off mid-word.
   */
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

/**
 * Owns speech end to end, so no generated goof ever handles an audio URL — or knows which
 * TTS vendor is configured.
 *
 * The policy, and why: throughput is far below chat volume — five channels is on the order
 * of 60-100 spoken messages per minute against bursts of hundreds of messages per second. So
 * most eligible messages will never be voiced, and the only question is *which* ones get
 * dropped. Answer: newest-first, one in flight per speaker, backlog discarded. A queue that
 * grows without bound is worse than one that drops, because TTS arriving 90 seconds late is
 * actively confusing on stream.
 */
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

    // An awaiting caller gets one promise that outlives every path this request can take:
    // queued, superseded, dispatched and played out, or failed. Settling on all of them is
    // the difference between a completion signal and a way to hang a goof forever.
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

  /**
   * The overlay reporting that a line stopped playing. Nothing else can know it — the runtime
   * hands out audio and hears nothing back — which is why this travels back up the instance
   * socket rather than being inferred here.
   *
   * Unknown ids are ignored rather than logged: an id can legitimately arrive after its
   * fallback timer already fired, after a restart, or from a second Browser Source pointed at
   * the same instance.
   */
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
      // An unreachable vendor resolves to the default rather than throwing: a binding outlives
      // the credentials it was made against, and a revoked key must cost a different-sounding
      // voice, not a silent stream.
      const provider = this.options.registry.get(binding?.provider);
      const voiceId = binding?.voiceId || undefined;

      // Closed-beta spend guard. Throws on the streamer's daily token limit so a long-running
      // goof stops cleanly. Caught by the surrounding `try` and routed through `onError`,
      // matching how synthesis failures already surface — a quota hit is a vendor-shaped
      // failure from the goof's perspective.
      this.options.onPreCall?.();
      const result = await provider.synthesize({ text, voiceId });
      const audioUrl = await this.storeAudio(result);

      this.options.onMetered?.({
        characters: text.length,
        // The vendor that actually served this line, which two speakers in one goof may well
        // disagree about — the whole reason this is read per call.
        provider: provider.name,
        // Not `voiceId` — that is undefined whenever the alias is unbound, and the provider
        // then bills for its own default. Metering has to name the voice the vendor actually
        // charged for, not the one the platform managed to resolve.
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

      // The channel stays occupied for the estimated playback duration, but the ordinary
      // caller does not wait for it: speak() resolves on dispatch unless it asked otherwise.
      // Awaiting the hold here for everyone would block the goof's handler for the length of
      // the line — and would serialise every request, so the drop policy below could never
      // engage. That is also why an awaiting caller waits on `armAwait` and not on this: the
      // channel frees on the estimate, and only the caller that asked to be sequenced pays
      // for accuracy.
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

  /**
   * Waits for the overlay's end signal, with the length estimate plus a grace period as the
   * backstop. The backstop is the load-bearing half: a goof must keep going with no Browser
   * Source open, with OBS closed, and across an overlay reload, and in all three cases the
   * signal simply never arrives.
   */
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

    // Everyone still waiting is released before the maps go. A goof being torn down may be
    // parked on `await speak(..., { await: true })` inside its own turn loop, and an
    // unresolved promise there would keep the instance's cleanup from ever running.
    for (const item of this.pending.values()) item.settle?.();
    this.pending.clear();
    for (const release of this.awaiting.values()) release();
    this.awaiting.clear();
  }
}
