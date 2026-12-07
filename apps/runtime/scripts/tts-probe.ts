/**
 * Run: pnpm --filter @goofs/runtime tts-probe -- <out-dir> [text]
 * `resolveTtsProvider` degrades to silence instead of throwing, so this probe is the only credential check.
 */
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
