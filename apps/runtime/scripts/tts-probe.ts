/**
 * Synthesizes one line through the *configured* provider and writes the bytes to a file.
 *
 * Two jobs, and the second is why it lives in the repo rather than in a scratch directory.
 * It is the cheapest possible check that a set of credentials actually works — a provider
 * that resolves is not a provider that authenticates, and `resolveTtsProvider` deliberately
 * degrades to silence rather than throwing, so nothing else in the system will tell you.
 * And it produces the fixture the overlay's analyser needs: real speech audio, checked in
 * once, so `SpeakingAvatar`'s motion is testable without spending on a synthesis per run.
 *
 *   pnpm --filter @goofs/runtime tts-probe -- <out-dir> [text]
 */
// Imported for its side effect: it is what anchors `.env` to the repo root.
import "../src/env";
import { writeFileSync } from "node:fs";
import { extensionForContentType, readTtsProviderName, resolveTtsProvider } from "@goofs/tts";
import { dropSep, fail } from "./lib/cli";

const argv = dropSep(process.argv.slice(2));
const outDir = argv[0] ?? ".";
const text =
  argv[1] ??
  "Testing, one two three. This line runs long on purpose, because the overlay's analyser " +
    "needs enough syllables to show the avatar actually moving.";

const requested = readTtsProviderName();
const provider = resolveTtsProvider();
console.log(
  `requested=${requested} resolved=${provider.name} audible=${provider.audible} voice=${provider.defaultVoiceId}`
);

// The gap between the two is the whole point: a missing or rejected key resolves to silence,
// and without this the only symptom is an overlay that never animates.
if (provider.name !== requested) {
  fail(`fell back to ${provider.name} — ${requested} credentials not usable`);
}

const started = Date.now();
const result = await provider.synthesize({ text });
const elapsed = Date.now() - started;

const path = `${outDir}/${provider.name}-probe${extensionForContentType(result.contentType)}`;
writeFileSync(path, result.audio);
console.log(`ok: ${result.audio.byteLength} bytes, ${result.contentType}, ${elapsed}ms -> ${path}`);
