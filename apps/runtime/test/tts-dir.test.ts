import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { ttsAudioDir } from "@goofs/platform-primitives/src/tts";
import { env } from "../src/env";

/**
 * The TTS audio directory is derived in one place — `@goofs/platform-primitives` — and this is
 * the rule that place follows.
 *
 * It used to be derived four ways, and the four did not agree: the runtime wrote and served
 * audio from `<cwd>/data/tts` while the web app measured `<repo root>/data/tts` for the
 * platform storage total. The writer and the measurer were looking at two directories, so the
 * cap counted bytes that were not there and the cache it was supposed to bound was never
 * pruned. The rule below is the whole contract between the two apps, and it is what this test
 * pins: a relative value is anchored at the repo root, an absolute one is used as it is, and
 * an unset one means the repo root's `data/tts`.
 *
 * `apps/web` cannot import this package — it is not one of that app's dependencies — so it
 * keeps its own copy of the same rule, and `apps/web/test/ttsDir.test.ts` pins the same three
 * cases there. One of the two tests fails the moment the copies drift apart.
 */

/** The repo root, from this file's own location: `apps/runtime/test` is three levels below it. */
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
