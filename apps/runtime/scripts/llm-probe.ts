/** This import is load-bearing: it anchors `.env` to the repo root. */
import "../src/env";
import { z } from "zod";
import { formatUsage, readLlmProviderName, resolveLlmProvider } from "@goofs/llm";
import { fail } from "./lib/cli";

const requested = readLlmProviderName();
const provider = resolveLlmProvider();
console.log(
  `requested=${requested} resolved=${provider.name} real=${provider.real} model=${provider.model}`
);

// The gap between the two is the whole point: a missing or rejected key resolves to the fixture,
// and without this the only symptom is scripted text that looks like it worked.
if (provider.name !== requested) {
  fail(`fell back to ${provider.name} — ${requested} credentials not usable`);
}

const started = Date.now();
const text = await provider.generateText({
  system: "You are terse. Answer in one short sentence.",
  prompt: "Name one thing a Twitch streamer does during a stream.",
  /** maxOutputTokens must cover a thinking model's reasoning plus the answer; too low a ceiling returns empty text that still bills. */
  maxOutputTokens: 512,
});
console.log(
  `text ok: ${Date.now() - started}ms, ` +
    `${formatUsage(text.usage)}, ` +
    `billed as ${text.usage.provider}/${text.usage.model}`
);
console.log(`  ${JSON.stringify(text.text)}`);

if (text.text.trim().length === 0) {
  fail("the call succeeded and returned no text at all");
}

/** Providers that put the schema in the system prompt can return well-formed JSON of the wrong shape; nesting and enums break first. */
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
  fail(
    "returned an object that does not match the schema",
    `${JSON.stringify(result.object, null, 2)}\n${JSON.stringify(parsed.error.issues, null, 2)}`
  );
}
console.log(`  ${JSON.stringify(result.object)}`);
