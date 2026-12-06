import assert from "node:assert/strict";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { ttsAudioDir } from "../src/lib/env";

/**
 * The web app's copy of the TTS audio directory rule.
 *
 * `@goofs/platform-primitives` owns that derivation and the runtime reads it from there, but
 * this app cannot import that package — it is not one of `apps/web`'s dependencies — so the
 * rule is written out again here. The two copies must not drift: this app caps the platform's
 * storage by measuring the directory the runtime writes into, and a second rule would leave the
 * cap counting bytes that are not there.
 *
 * `apps/runtime/test/ttsDir.test.ts` pins the same three cases on the other side, so one of the
 * two tests fails the moment the copies drift apart.
 *
 * The repo root this app anchors at is its own business — it finds it from its working
 * directory, which is the app directory (see the comment at the top of `src/lib/env.ts`) — so
 * the expectations below use the same anchor. What is pinned here is the rule: a relative value
 * is anchored at that root, an absolute one is used as it is, and an unset one means the root's
 * `data/tts`.
 */
const REPO_ROOT = resolve(process.cwd(), "..", "..");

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
});
