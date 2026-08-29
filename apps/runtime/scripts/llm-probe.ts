/**
 * Sends one prompt and one schema through the *configured* provider and prints what came back.
 *
 * The exact counterpart of `tts-probe`, and it exists for the same reason: a provider that
 * resolves is not a provider that authenticates, and `resolveLlmProvider` deliberately degrades
 * to the fixture rather than throwing, so nothing else in the system will tell you that a key is
 * wrong — generation will just quietly keep working and prove nothing.
 *
 * It probes both halves of the contract rather than only `generateText`, because the two are not
 * equally supported across vendors. Schema enforcement is where OpenAI-compatible APIs stop being
 * compatible: some constrain decoding to the schema, others are put into plain JSON mode with the
 * schema in the system prompt and can return well-formed JSON of the wrong shape. `generateObject`
 * is also what M6's codegen and every model-driven goof reach for, so a vendor that fails this
 * half is unusable here even if its text half is perfect.
 *
 *   pnpm --filter @goofs/runtime llm-probe
 */
// Imported for its side effect: it is what anchors `.env` to the repo root.
import "../src/env";
import { z } from "zod";
import { formatUsage, readLlmProviderName, resolveLlmProvider } from "@goofs/llm";

const requested = readLlmProviderName();
const provider = resolveLlmProvider();
console.log(
  `requested=${requested} resolved=${provider.name} real=${provider.real} model=${provider.model}`
);

// The gap between the two is the whole point: a missing or rejected key resolves to the fixture,
// and without this the only symptom is scripted text that looks like it worked.
if (provider.name !== requested) {
  console.error(`FAILED: fell back to ${provider.name} — ${requested} credentials not usable`);
  process.exit(1);
}

const started = Date.now();
const text = await provider.generateText({
  system: "You are terse. Answer in one short sentence.",
  prompt: "Name one thing a Twitch streamer does during a stream.",
  /**
   * Room for a thinking model to think *and* answer.
   *
   * It was 128, and a real run came back with an empty string having spent all 128 tokens
   * reasoning — which this printed as `text ok`. A probe that exists to tell a degraded
   * provider from a working one must not report a truncated answer as a pass, and the ceiling
   * that squeezed it out was ours rather than the vendor's.
   */
  maxOutputTokens: 512,
});
console.log(
  `text ok: ${Date.now() - started}ms, ` +
    `${formatUsage(text.usage)}, ` +
    `billed as ${text.usage.provider}/${text.usage.model}`
);
console.log(`  ${JSON.stringify(text.text)}`);

// An answer of nothing is the failure this probe is for: the call succeeded, was billed, and
// produced no text. DeepSeek documents JSON mode as able to return empty content, and a
// thinking model can also simply run out of ceiling before it starts writing.
if (text.text.trim().length === 0) {
  console.error("FAILED: the call succeeded and returned no text at all");
  process.exit(1);
}

/**
 * Deliberately more than one flat string. Nesting, an enum, a constrained number and an array
 * are the parts a prompt-injected schema gets wrong first, and a probe that only asks for
 * `{ message: string }` would pass on a vendor that cannot do the shapes a real goof declares.
 */
const schema = z.object({
  name: z.string(),
  players: z.number().int().min(2).max(8),
  mode: z.enum(["chaos", "calm"]),
  rules: z.array(z.string()).min(2),
  scoring: z.object({ perWin: z.number(), notes: z.string() }),
});

const objectStarted = Date.now();
const result = await provider.generateObject({
  system: "You invent small Twitch stream games.",
  prompt: "Invent one, and describe it in the given shape.",
  schema,
});
console.log(
  `object ok: ${Date.now() - objectStarted}ms, ` +
    `${formatUsage(result.usage)}, ` +
    `billed as ${result.usage.provider}/${result.usage.model}`
);

// The provider is not required to validate, so the probe does. A vendor whose schema support is
// prompt-injected rather than API-enforced fails here, which is exactly what is worth knowing.
const parsed = schema.safeParse(result.object);
if (!parsed.success) {
  console.error("FAILED: returned an object that does not match the schema");
  console.error(JSON.stringify(result.object, null, 2));
  console.error(parsed.error.issues);
  process.exit(1);
}
console.log(`  ${JSON.stringify(result.object)}`);
