import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

function audioDir(): string {
  return process.env.TTS_AUDIO_DIR ?? join(process.cwd(), "data", "tts");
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
  const dir = audioDir();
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
   * How long a channel stays occupied after delivery. An estimate for now: the overlay does
   * not report playback-ended back to the runtime, so we approximate from length.
   */
  estimateDurationMs?: (text: string) => number;
  /** Metering hook, attributed per instance. Carries the provider, since rates differ. */
  onMetered?: (usage: SpeechUsage) => void;
  /** Lets the panel offer bindings for aliases a goof actually uses. */
  onVoiceRequested?: (alias: string) => void;
  onError?: (err: unknown) => void;
}

const DEFAULT_CHANNELS = 5;
/** Rough speaking pace. Only used for the channel-occupancy estimate above. */
const CHARS_PER_SECOND = 14;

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

  private active = 0;
  private inFlight = new Set<string>();
  /** At most one pending item per speaker — a newer request replaces the older one. */
  private pending = new Map<string, { text: string; alias?: string; seq: number }>();
  private seq = 0;
  private timers = new Set<NodeJS.Timeout>();
  private disposed = false;

  constructor(private readonly options: SpeechDirectorOptions) {
    this.channels = options.channels ?? DEFAULT_CHANNELS;
    this.storeAudio = options.storeAudio ?? storeSpeechAudio;
    this.estimateDurationMs =
      options.estimateDurationMs ??
      ((text) => Math.ceil((text.length / CHARS_PER_SECOND) * 1000));
  }

  async speak(text: string, opts?: { as?: string; voice?: string }): Promise<void> {
    if (this.disposed) return;
    const speaker = opts?.as ?? "default";
    if (opts?.voice) this.options.onVoiceRequested?.(opts.voice);

    if (this.inFlight.has(speaker) || this.active >= this.channels) {
      this.pending.set(speaker, { text, alias: opts?.voice, seq: ++this.seq });
      return;
    }

    await this.run(speaker, text, opts?.voice);
  }

  private async run(speaker: string, text: string, alias?: string): Promise<void> {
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

      if (!this.disposed) this.options.deliver({ speaker, audioUrl, text });

      // The channel stays occupied for the estimated playback duration, but the caller does
      // not wait for it: speak() resolves on dispatch, per the SDK contract. Awaiting the
      // hold here would block the goof's handler for the length of the line — and would also
      // serialise every request, so the drop policy below could never engage.
      holding = true;
      void this.holdChannel(this.estimateDurationMs(text)).then(() => this.release(speaker));
    } catch (err) {
      this.options.onError?.(err);
    } finally {
      if (!holding) this.release(speaker);
    }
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
      void this.run(bestSpeaker, item.text, item.alias);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.pending.clear();
  }
}
