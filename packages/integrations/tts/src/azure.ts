import {
  TtsNotConfiguredError,
  type SynthesisRequest,
  type SynthesisResult,
  type TtsProvider,
} from "./types";

const FALLBACK_VOICE = "en-US-JennyNeural";

/** The provider table in `index.ts` reads this name, so the env var is written once. */
export const AZURE_SPEECH_KEY_ENV = "AZURE_SPEECH_KEY";

/** Credentials must already be in the environment: `.env` is loaded by `apps/runtime/src/env.ts`, not by this process. */
export function createAzureProvider(): TtsProvider {
  const apiKey = process.env[AZURE_SPEECH_KEY_ENV];
  const region = process.env.AZURE_SPEECH_REGION;

  if (!apiKey) throw new TtsNotConfiguredError(`${AZURE_SPEECH_KEY_ENV} is not set`);
  if (!region) throw new TtsNotConfiguredError("AZURE_SPEECH_REGION is not set");

  const defaultVoiceId = process.env.AZURE_SPEECH_VOICE ?? FALLBACK_VOICE;
  const outputFormat =
    process.env.AZURE_SPEECH_FORMAT ?? "audio-24khz-48kbitrate-mono-mp3";

  return {
    name: "azure",
    audible: true,
    defaultVoiceId,

    async synthesize(request: SynthesisRequest): Promise<SynthesisResult> {
      const voiceId = request.voiceId ?? defaultVoiceId;
      // Locale is the voice name's own prefix; Azure rejects SSML whose xml:lang disagrees.
      const locale = voiceId.split("-").slice(0, 2).join("-") || "en-US";

      const res = await fetch(
        `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`,
        {
          method: "POST",
          headers: {
            "Ocp-Apim-Subscription-Key": apiKey,
            "content-type": "application/ssml+xml",
            "X-Microsoft-OutputFormat": outputFormat,
          },
          body:
            `<speak version="1.0" xml:lang="${locale}">` +
            `<voice xml:lang="${locale}" name="${voiceId}">${escapeXml(request.text)}</voice>` +
            `</speak>`,
        }
      );

      if (!res.ok) {
        throw new Error(
          `Azure TTS failed: ${res.status} ${await res.text().catch(() => "")}`
        );
      }

      return {
        audio: new Uint8Array(await res.arrayBuffer()),
        contentType: outputFormat.includes("mp3") ? "audio/mpeg" : "audio/wav",
      };
    },
  };
}

/** Spoken text is attacker-controlled: interpolating it into SSML unescaped lets a viewer inject markup. */
function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
