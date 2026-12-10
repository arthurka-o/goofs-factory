import {
  TtsNotConfiguredError,
  type SynthesisRequest,
  type SynthesisResult,
  type TtsProvider,
} from "./types";

/** Rachel — ElevenLabs' stock voice, so a fresh install speaks without any configuration. */
const FALLBACK_VOICE = "21m00Tcm4TlvDq8ikWAM";

/** The provider table in `index.ts` reads this name, so the env var is written once. */
export const ELEVENLABS_API_KEY_ENV = "ELEVENLABS_API_KEY";

/**
 * ElevenLabs Flash v2.5, non-streaming: it is the low-latency model, and chat messages are
 * short enough that streaming buys little for the added complexity.
 */
export function createElevenLabsProvider(): TtsProvider {
  const apiKey = process.env[ELEVENLABS_API_KEY_ENV];
  if (!apiKey) {
    throw new TtsNotConfiguredError(`${ELEVENLABS_API_KEY_ENV} is not set`);
  }

  const model = process.env.ELEVENLABS_MODEL ?? "eleven_flash_v2_5";
  const defaultVoiceId = process.env.ELEVENLABS_VOICE_ID ?? FALLBACK_VOICE;

  return {
    name: "elevenlabs",
    audible: true,
    defaultVoiceId,

    async synthesize(request: SynthesisRequest): Promise<SynthesisResult> {
      const voiceId = request.voiceId ?? defaultVoiceId;

      const res = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
        {
          method: "POST",
          headers: {
            "xi-api-key": apiKey,
            "content-type": "application/json",
            accept: "audio/mpeg",
          },
          body: JSON.stringify({ text: request.text, model_id: model }),
        }
      );

      if (!res.ok) {
        throw new Error(
          `ElevenLabs TTS failed: ${res.status} ${await res.text().catch(() => "")}`
        );
      }

      return {
        audio: new Uint8Array(await res.arrayBuffer()),
        contentType: res.headers.get("content-type") ?? "audio/mpeg",
      };
    },
  };
}
