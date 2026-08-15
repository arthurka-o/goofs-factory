import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface TtsResult {
  audioUrl: string;
}

function audioDir(): string {
  return process.env.TTS_AUDIO_DIR ?? join(process.cwd(), "data", "tts");
}

function publicBaseUrl(): string {
  return process.env.RUNTIME_PUBLIC_URL ?? "http://localhost:4001";
}

/** Tiny silent mono WAV, used as a stand-in when ELEVENLABS_API_KEY isn't set yet. */
function silentWav(durationSeconds = 1, sampleRate = 8000): Buffer {
  const numSamples = Math.floor(durationSeconds * sampleRate);
  const dataSize = numSamples * 2; // 16-bit mono
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  // Data section stays zeroed (silence).
  return buffer;
}

/**
 * ElevenLabs Flash v2.5, non-streaming (chat messages are short, so streaming buys little
 * for MVP). Falls back to a silent placeholder + warning when ELEVENLABS_API_KEY isn't set,
 * so local dev and dry-mode work before real creds are wired up.
 */
export async function synthesizeSpeech(
  text: string,
  voiceId: string
): Promise<TtsResult> {
  const dir = audioDir();
  mkdirSync(dir, { recursive: true });
  const apiKey = process.env.ELEVENLABS_API_KEY;

  if (!apiKey) {
    console.warn(
      "[tts] ELEVENLABS_API_KEY not set — returning silent placeholder audio"
    );
    const id = randomUUID();
    writeFileSync(join(dir, `${id}.wav`), silentWav());
    return { audioUrl: `${publicBaseUrl()}/tts/${id}.wav` };
  }

  const res = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
    {
      method: "POST",
      headers: { "xi-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ text, model_id: "eleven_flash_v2_5" }),
    }
  );

  if (!res.ok) {
    throw new Error(
      `ElevenLabs TTS request failed: ${res.status} ${await res.text()}`
    );
  }

  const bytes = Buffer.from(await res.arrayBuffer());
  const id = randomUUID();
  writeFileSync(join(dir, `${id}.mp3`), bytes);
  return { audioUrl: `${publicBaseUrl()}/tts/${id}.mp3` };
}

export interface Speech {
  speaker: string;
  audioUrl: string;
  text: string;
}

export interface SpeechDirectorOptions {
  /**
   * Concurrent audio channels. Several voices may legitimately play at once — D&D personas
   * talking over each other, multiple chess pieces reacting — so this is not 1.
   */
  channels?: number;
  defaultVoiceId: string;
  deliver: (speech: Speech) => void;
  /** Injectable so tests can exercise the drop policy without hitting ElevenLabs. */
  synthesize?: (text: string, voiceId: string) => Promise<TtsResult>;
  /**
   * How long a channel stays occupied after delivery. An estimate for now: the overlay does
   * not yet report playback-ended back to the runtime, so we approximate from length.
   * Replace with a real end-of-playback signal when the overlay host lands.
   */
  estimateDurationMs?: (text: string) => number;
  /** Metering hook, attributed per instance. Cheap now, expensive to retrofit later. */
  onMetered?: (usage: { characters: number; voiceId: string }) => void;
  onError?: (err: unknown) => void;
}

const DEFAULT_CHANNELS = 5;
/** Roughly Flash v2.5's pace. Only used for the channel-occupancy estimate above. */
const CHARS_PER_SECOND = 14;

/**
 * Owns speech end to end, so no generated goof ever handles an audio URL.
 *
 * The policy, and why: throughput is far below chat volume — five channels is on the order
 * of 60-100 spoken messages per minute against bursts of hundreds of messages per second.
 * So most eligible messages will never be voiced, and the only question is *which* ones get
 * dropped. Answer: newest-first, one in flight per speaker, backlog discarded. A queue that
 * grows without bound is worse than one that drops, because TTS arriving 90 seconds late is
 * actively confusing on stream.
 */
export class SpeechDirector {
  private readonly channels: number;
  private readonly synthesize: (text: string, voiceId: string) => Promise<TtsResult>;
  private readonly estimateDurationMs: (text: string) => number;

  private active = 0;
  private inFlight = new Set<string>();
  /** At most one pending item per speaker — a newer request replaces the older one. */
  private pending = new Map<string, { text: string; voiceId: string; seq: number }>();
  private seq = 0;
  private timers = new Set<NodeJS.Timeout>();
  private disposed = false;

  constructor(private readonly options: SpeechDirectorOptions) {
    this.channels = options.channels ?? DEFAULT_CHANNELS;
    this.synthesize = options.synthesize ?? synthesizeSpeech;
    this.estimateDurationMs =
      options.estimateDurationMs ??
      ((text) => Math.ceil((text.length / CHARS_PER_SECOND) * 1000));
  }

  async speak(text: string, opts?: { as?: string; voiceId?: string }): Promise<void> {
    if (this.disposed) return;
    const speaker = opts?.as ?? "default";
    const voiceId = opts?.voiceId ?? this.options.defaultVoiceId;

    if (this.inFlight.has(speaker) || this.active >= this.channels) {
      this.pending.set(speaker, { text, voiceId, seq: ++this.seq });
      return;
    }

    await this.run(speaker, text, voiceId);
  }

  private async run(speaker: string, text: string, voiceId: string): Promise<void> {
    this.inFlight.add(speaker);
    this.active += 1;

    try {
      const { audioUrl } = await this.synthesize(text, voiceId);
      this.options.onMetered?.({ characters: text.length, voiceId });
      if (!this.disposed) this.options.deliver({ speaker, audioUrl, text });
      await this.holdChannel(this.estimateDurationMs(text));
    } catch (err) {
      this.options.onError?.(err);
    } finally {
      this.inFlight.delete(speaker);
      this.active -= 1;
      this.drain();
    }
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

  /** Newest-first: whatever was asked for most recently is what a viewer is still expecting. */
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
      void this.run(bestSpeaker, item.text, item.voiceId);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.pending.clear();
  }
}
