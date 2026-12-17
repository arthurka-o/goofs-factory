import type { AudioCode, AudioResult } from "./protocol.js";

export interface AudioEvent {
  readonly type: "play" | "end" | "stop";
  readonly cue: string;
  readonly at: number;
  readonly ok?: boolean;
  readonly code?: AudioCode;
}

export interface AudioPlayOptions {
  readonly volume?: number;
  readonly loop?: boolean;
  readonly fadeMs?: number;
  readonly mime?: string;
}

export interface AudioEngineOptions {
  readonly enabled: boolean;
  readonly cues: readonly string[];
  readonly fetchCue: (cue: string) => Promise<ArrayBuffer | null>;
  readonly maxStartsPerSecond?: number;
  readonly maxConcurrentVoices?: number;
  readonly onEvent?: (event: AudioEvent) => void;
}

interface Voice {
  readonly id: number;
  readonly cue: string;
  readonly source: AudioBufferSourceNode | HTMLAudioElement;
  readonly stop: () => void;
}

/**
 * The host owned audio engine. The view never touches WebAudio; it asks the shell over the port
 * and the shell decides whether the cue is allowed and whether the rate budget allows it.
 */
export class AudioBridge {
  #options: AudioEngineOptions;
  #context: AudioContext | null = null;
  #starts: number[] = [];
  #voices = new Map<number, Voice>();
  #nextVoice = 1;
  #volumes = new Map<string, number>();

  readonly calls: { cue: string; at: number }[] = [];

  constructor(options: AudioEngineOptions) {
    this.#options = options;
  }

  get voiceCount(): number {
    return this.#voices.size;
  }

  async play(
    cue: string,
    options: AudioPlayOptions = {},
  ): Promise<AudioResult> {
    return this.#play(cue, options, null);
  }

  /** Plays host-supplied audio bytes (a TTS clip) without a manifest cue lookup. */
  async playClip(
    cue: string,
    bytes: ArrayBuffer,
    options: AudioPlayOptions = {},
  ): Promise<AudioResult> {
    return this.#play(cue, options, bytes);
  }

  async #play(
    cue: string,
    options: AudioPlayOptions,
    supplied: ArrayBuffer | null,
  ): Promise<AudioResult> {
    const at = Date.now();
    if (!this.#options.enabled) {
      this.#record(cue, at, false, "blocked");
      return { ok: false, code: "blocked" };
    }
    if (cue.length === 0 || cue.length > 256) {
      this.#record(cue, at, false, "bad_cue");
      return { ok: false, code: "bad_cue" };
    }
    if (!supplied && !this.#options.cues.includes(cue)) {
      this.#record(cue, at, false, "denied");
      return { ok: false, code: "denied" };
    }
    const maxStarts = this.#options.maxStartsPerSecond ?? 8;
    const maxVoices = this.#options.maxConcurrentVoices ?? 4;
    this.#starts = this.#starts.filter((stamp) => at - stamp < 1000);
    if (this.#starts.length >= maxStarts || this.#voices.size >= maxVoices) {
      this.#record(cue, at, false, "rate_limited");
      return { ok: false, code: "rate_limited" };
    }
    this.#starts.push(at);

    const bytes = supplied ?? (await this.#options.fetchCue(cue));
    if (!bytes) {
      this.#record(cue, at, false, "not_found");
      return { ok: false, code: "not_found" };
    }
    const volume = options.volume ?? this.#volumes.get(cue) ?? 1;
    const fadeMs = options.fadeMs ?? 0;
    try {
      await this.#start(cue, bytes, volume, options.loop === true, fadeMs, options.mime);
    } catch (error) {
      this.#record(cue, at, false, "unsupported");
      this.#options.onEvent?.({ type: "play", cue, at, ok: false, code: "unsupported" });
      void error;
      return { ok: false, code: "unsupported" };
    }
    this.#record(cue, at, true, "played");
    this.#options.onEvent?.({ type: "play", cue, at, ok: true, code: "played" });
    return { ok: true, code: "played" };
  }

  stop(cue: string): AudioResult {
    const at = Date.now();
    for (const [id, voice] of [...this.#voices.entries()]) {
      if (cue.length > 0 && voice.cue !== cue) continue;
      voice.stop();
      this.#voices.delete(id);
    }
    this.#options.onEvent?.({ type: "stop", cue, at, ok: true });
    return { ok: true, code: "played" };
  }

  setVolume(cue: string, volume: number): AudioResult {
    const at = Date.now();
    const clamped = Math.min(Math.max(volume, 0), 1);
    this.#volumes.set(cue, clamped);
    for (const voice of this.#voices.values()) {
      if (voice.cue !== cue) continue;
      if (voice.source instanceof HTMLAudioElement) {
        voice.source.volume = clamped;
      }
    }
    this.#options.onEvent?.({ type: "play", cue, at, ok: true, code: "played" });
    return { ok: true, code: "played" };
  }

  dispose(): void {
    for (const voice of this.#voices.values()) voice.stop();
    this.#voices.clear();
    const context = this.#context;
    this.#context = null;
    if (context && context.state !== "closed") void context.close();
  }

  #record(cue: string, at: number, ok: boolean, code: AudioCode): void {
    this.calls.push({ cue, at });
    if (this.calls.length > 50) this.calls.shift();
    void ok;
    void code;
  }

  #audioContext(): AudioContext | null {
    if (this.#context) return this.#context;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      const context = new Ctor();
      this.#context = context;
      return context;
    } catch {
      return null;
    }
  }

  async #start(
    cue: string,
    bytes: ArrayBuffer,
    volume: number,
    loop: boolean,
    fadeMs: number,
    mime?: string,
  ): Promise<void> {
    const context = this.#audioContext();
    if (context && context.state === "running") {
      const buffer = await context.decodeAudioData(bytes.slice(0));
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = loop;
      const gain = context.createGain();
      gain.gain.setValueAtTime(fadeMs > 0 ? 0 : volume, context.currentTime);
      if (fadeMs > 0) {
        gain.gain.linearRampToValueAtTime(volume, context.currentTime + fadeMs / 1000);
      }
      source.connect(gain);
      gain.connect(context.destination);
      const id = this.#nextVoice++;
      const voice: Voice = {
        id,
        cue,
        source,
        stop: () => {
          try {
            source.stop();
          } catch {
            // the source may already have ended
          }
          source.disconnect();
          gain.disconnect();
        },
      };
      source.onended = () => {
        this.#voices.delete(id);
        this.#options.onEvent?.({ type: "end", cue, at: Date.now() });
      };
      this.#voices.set(id, voice);
      source.start();
      return;
    }

    const blob = new Blob([bytes], { type: mime ?? "audio/mpeg" });
    const url = URL.createObjectURL(blob);
    const element = new Audio(url);
    element.volume = volume;
    element.loop = loop;
    const id = this.#nextVoice++;
    const voice: Voice = {
      id,
      cue,
      source: element,
      stop: () => {
        element.pause();
        URL.revokeObjectURL(url);
      },
    };
    element.onended = () => {
      this.#voices.delete(id);
      URL.revokeObjectURL(url);
      this.#options.onEvent?.({ type: "end", cue, at: Date.now() });
    };
    this.#voices.set(id, voice);
    await element.play();
  }
}
