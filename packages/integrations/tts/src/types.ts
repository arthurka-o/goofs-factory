/**
 * A provider returns audio bytes only: no file writes, URL minting, queueing, or retries.
 * Those concerns live in `@goofs/platform-primitives`, identical for every provider.
 */

export interface SynthesisRequest {
  text: string;
  /**
   * voiceId is a provider-specific id already resolved from a platform alias by the caller.
   * Alias-to-id binding lives in the streamer's instance config.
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
  /** audible reflects the resolved provider, not configuration: a missing key degrades to silence at resolve time. */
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
