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

export interface AudioVoiceState {
  readonly cue: string;
  readonly loop: boolean;
}

interface Voice {
  readonly id: number;
  readonly cue: string;
  readonly loop: boolean;
  readonly source: AudioBufferSourceNode | HTMLAudioElement;
  readonly stop: () => void;
}

/** Host-owned audio engine: the view asks over the port and the shell enforces cue policy. */
export class AudioBridge {
  #options: AudioEngineOptions;
  #context: AudioContext | null = null;
  #starts: number[] = [];
  #pending = new Map<number, string>();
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

  voiceStates(): AudioVoiceState[] {
    return [...this.#voices.values()].map((voice) => ({
      cue: voice.cue,
      loop: voice.loop,
    }));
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
    if (!this.#options.enabled) return this.#fail(cue, at, "blocked");
    if (cue.length === 0 || cue.length > 256) return this.#fail(cue, at, "bad_cue");
    if (!supplied && !this.#options.cues.includes(cue)) return this.#fail(cue, at, "denied");
    const maxStarts = this.#options.maxStartsPerSecond ?? 8;
    const maxVoices = this.#options.maxConcurrentVoices ?? 4;
    this.#starts = this.#starts.filter((stamp) => at - stamp < 1000);
    // A voice can already be stoppable while its HTMLAudioElement.play() is still pending.
    const occupied = new Set([...this.#pending.keys(), ...this.#voices.keys()]);
    if (this.#starts.length >= maxStarts || occupied.size >= maxVoices) {
      return this.#fail(cue, at, "rate_limited");
    }
    this.#starts.push(at);

    // Stop can arrive during ticket renewal or decoding. A later play of the same cue is independent.
    const id = this.#nextVoice++;
    this.#pending.set(id, cue);
    try {
      const bytes = supplied ?? (await this.#options.fetchCue(cue));
      if (!this.#pending.has(id)) return this.#fail(cue, at, "blocked");
      if (!bytes) return this.#fail(cue, at, "not_found");
      const volume = options.volume ?? this.#volumes.get(cue) ?? 1;
      const fadeMs = options.fadeMs ?? 0;
      await this.#start(id, cue, bytes, volume, options.loop === true, fadeMs, options.mime);
      if (!this.#pending.has(id)) return this.#fail(cue, at, "blocked");
    } catch {
      const voice = this.#voices.get(id);
      if (voice) {
        this.#voices.delete(id);
        voice.stop();
      }
      return this.#fail(cue, at, this.#pending.has(id) ? "unsupported" : "blocked");
    } finally {
      this.#pending.delete(id);
    }
    this.#record(cue, at, true, "played");
    this.#options.onEvent?.({ type: "play", cue, at, ok: true, code: "played" });
    return { ok: true, code: "played" };
  }

  #fail(cue: string, at: number, code: AudioCode): AudioResult {
    this.#record(cue, at, false, code);
    this.#options.onEvent?.({ type: "play", cue, at, ok: false, code });
    return { ok: false, code };
  }

  stop(cue: string): AudioResult {
    const at = Date.now();
    for (const [id, pendingCue] of this.#pending) {
      if (!cue || pendingCue === cue) this.#pending.delete(id);
    }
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
    this.#pending.clear();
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
    id: number,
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
      if (!this.#pending.has(id)) return;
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
      const voice: Voice = {
        id,
        cue,
        loop,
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
    const voice: Voice = {
      id,
      cue,
      loop,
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
