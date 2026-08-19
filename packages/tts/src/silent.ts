import type { SynthesisResult, TtsProvider } from "./types";

/**
 * A provider that returns silence.
 *
 * This is what makes the speech path — queueing, the channel budget, the drop policy,
 * delivery — exercisable with no credentials and no metered spend, which is the same reason
 * bingo uses no capabilities. It is selected automatically when nothing else is configured,
 * so a fresh checkout runs dry-mode end to end.
 *
 * It does **not** exercise the overlay's analyser graph, and an earlier version of this
 * comment claimed it did. The samples below are zeroed, so the analyser reads 128 for every
 * bin and `SpeakingAvatar` never moves — a browser run confirmed 299 reads, all silent. For
 * animation, use the `fixture` provider, which is credential-free in the same way and has an
 * actual amplitude envelope.
 */
export function createSilentProvider(): TtsProvider {
  return {
    name: "silent",
    audible: false,
    defaultVoiceId: "silent",

    async synthesize({ text }): Promise<SynthesisResult> {
      // Roughly the real thing's duration, so timing-dependent behaviour looks the same.
      const seconds = Math.max(0.5, Math.min(text.length / 14, 30));
      return { audio: silentWav(seconds), contentType: "audio/wav" };
    },
  };
}

function silentWav(durationSeconds: number, sampleRate = 8000): Uint8Array {
  const numSamples = Math.floor(durationSeconds * sampleRate);
  const dataSize = numSamples * 2; // 16-bit mono
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };

  ascii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, dataSize, true);
  // Sample data stays zeroed.

  return new Uint8Array(buffer);
}
