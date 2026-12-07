import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { ttsAudioDir } from "@goofs/platform-primitives/src/tts";
import { env } from "../src/env";

/**
 * `apps/web` cannot import `@goofs/platform-primitives` and keeps its own copy of this rule.
 * Change both copies or one of the two tests fails.
 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const original = process.env.TTS_AUDIO_DIR;

/** Runs `fn` with `TTS_AUDIO_DIR` set to `value`, and puts the environment back afterwards. */
function withAudioDir(value: string | undefined, fn: () => void): void {
  if (value === undefined) delete process.env.TTS_AUDIO_DIR;
  else process.env.TTS_AUDIO_DIR = value;
  try {
    fn();
  } finally {
    if (original === undefined) delete process.env.TTS_AUDIO_DIR;
    else process.env.TTS_AUDIO_DIR = original;
  }
}

describe("the TTS audio directory", () => {
  test("unset means the repo root's data/tts", () => {
    withAudioDir(undefined, () => {
      assert.equal(ttsAudioDir(), resolve(REPO_ROOT, "data", "tts"));
    });
  });

  test("a relative value is anchored at the repo root", () => {
    withAudioDir("./data/audio", () => {
      assert.equal(ttsAudioDir(), resolve(REPO_ROOT, "data", "audio"));
    });
  });

  test("an absolute value is used as it is", () => {
    withAudioDir("/tmp/goofs-tts", () => {
      assert.equal(ttsAudioDir(), "/tmp/goofs-tts");
    });
  });

  test("an empty value is a misconfiguration, not the repo root", () => {
    withAudioDir("", () => {
      assert.equal(ttsAudioDir(), resolve(REPO_ROOT, "data", "tts"));
    });
  });

  test("the runtime's env and the package agree", () => {
    assert.equal(env.ttsAudioDir, ttsAudioDir());
  });
});
