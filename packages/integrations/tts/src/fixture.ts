import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SynthesisResult, TtsProvider } from "./types";

const FIXTURE_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "speech.mp3");

/**
 * The same bytes come back for any text: audio never matches the words, duration never matches the length.
 * Channel budget occupancy is estimated from the text, not from this fixture's audio.
 */
export function createFixtureProvider(): TtsProvider {
  // Read once: it is ~95KB and every synthesis returns the same bytes.
  const audio = new Uint8Array(readFileSync(FIXTURE_PATH));

  return {
    name: "fixture",
    audible: true,
    defaultVoiceId: "fixture",

    async synthesize(): Promise<SynthesisResult> {
      return { audio, contentType: "audio/mpeg" };
    },
  };
}
