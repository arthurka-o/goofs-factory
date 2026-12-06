/**
 * The TTS provider contract.
 *
 * A provider turns text into audio bytes and nothing else. It does not write files, mint
 * URLs, queue, retry, or decide what gets dropped — those are platform policy and live in
 * `@goofs/platform-primitives`, identical whichever provider is configured. Keeping the
 * surface this narrow is what makes a second provider a small file rather than a parallel
 * implementation of the whole speech path.
 */

export interface SynthesisRequest {
  text: string;
  /**
   * A **provider-specific** voice identifier, already resolved from a platform voice alias
   * by the caller. Goof code never produces one of these — it names an alias, and the
   * streamer's instance config binds that alias to whatever the current provider calls it.
   */
  voiceId?: string;
}

export interface SynthesisResult {
  audio: Uint8Array;
  /** Drives the stored file's extension, so the browser gets a playable type. */
  contentType: string;
}

export interface TtsProvider {
  readonly name: string;
  /**
   * Whether this provider produces speech anyone can hear.
   *
   * A property of the *resolved* provider rather than of configuration, because a missing
   * key degrades to silence at resolve time — asking "what did the operator ask for" would
   * let the panel tell a streamer speech is working while it is silently doing nothing.
   */
  readonly audible: boolean;
  /** Used when a request resolves to no voice at all. */
  readonly defaultVoiceId: string;
  synthesize(request: SynthesisRequest): Promise<SynthesisResult>;
}

/** Thrown at resolve time, so a missing key is a startup-shaped failure, not a mid-stream one. */
export class TtsNotConfiguredError extends Error {}

const EXTENSIONS: Record<string, string> = {
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/wav": ".wav",
  "audio/wave": ".wav",
  "audio/x-wav": ".wav",
  "audio/ogg": ".ogg",
  "audio/webm": ".webm",
};

export function extensionForContentType(contentType: string): string {
  return EXTENSIONS[contentType.split(";")[0].trim().toLowerCase()] ?? ".mp3";
}
