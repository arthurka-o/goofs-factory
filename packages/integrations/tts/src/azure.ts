import {
  TtsNotConfiguredError,
  type SynthesisRequest,
  type SynthesisResult,
  type TtsProvider,
} from "./types";

const FALLBACK_VOICE = "en-US-JennyNeural";

/**
 * Azure AI Speech.
 *
 * This exists to keep the provider interface honest. An interface with one implementation is
 * indistinguishable from that implementation's shape — the same reason two goofs run against
 * the platform at all times — and writing it is what surfaced the parts of the old code that
 * were ElevenLabs-specific without looking it: SSML rather than a JSON body, a subscription
 * key rather than a bearer-ish header, an explicit output-format header rather than a
 * negotiated content type, and voice names (`en-US-JennyNeural`) rather than opaque ids.
 *
 * **Verified against a real Azure account** (2026-08-19): one line synthesized in ~0.8s to a
 * 24kHz mono MP3, peaking at -2.4dB. The checked-in speech fixture is its output. Nothing in
 * the call shape needed changing — but note that credentials reaching this process at all
 * required fixing where `apps/runtime/src/env.ts` loads `.env` from.
 */
export function createAzureProvider(): TtsProvider {
  const apiKey = process.env.AZURE_SPEECH_KEY;
  const region = process.env.AZURE_SPEECH_REGION;

  if (!apiKey) throw new TtsNotConfiguredError("AZURE_SPEECH_KEY is not set");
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

/**
 * The text being spoken is chat-derived and therefore attacker-controlled. Interpolating it
 * into SSML unescaped would let a viewer inject markup into the request — at best breaking
 * the call, at worst rewriting the voice. Same posture as escaping chat text in a view.
 */
function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
