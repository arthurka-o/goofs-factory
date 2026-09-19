/**
 * Drafts scenarios for real descriptions through the *configured* vendor, and prints them.
 *
 * Drafting is the second place in the flow where a model's judgment decides what gets built,
 * and like triage nothing in `pnpm test` touches that judgment: every scenario test scripts the
 * answer, because what those tests are for is the code around the call — that a list of twenty
 * is cut down, that a blank sentence is dropped, that a verdict cannot land on a sentence the
 * streamer never touched. None of that says whether a real vendor writes five sentences a
 * streamer would recognise as their goof. This is how you find that out.
 *
 * **What to read the output for**, in order:
 *
 * 1. **The three cases.** Empty, repeat and restart are what descriptions never mention and
 *    goofs get wrong, so each draft is scored on whether it covers them. The scoring is a
 *    keyword sweep and therefore approximate — a miss is a prompt to read the draft, not a
 *    verdict on it.
 * 2. **Whether a sentence states a decision.** "Viewers can join" is a restatement; "typing
 *    it twice does not add them twice" is a decision the streamer can disagree with. The
 *    second kind is the only kind worth showing anyone.
 * 3. **Anything flagged outward.** A goof posting under the streamer's account has to be one
 *    sentence, on its own, deletable. The one near miss this flow has had was a goof that
 *    posted and had no sentence saying so.
 *
 *   pnpm --filter @goofs/runtime scenario-probe                    # the battery
 *   pnpm --filter @goofs/runtime scenario-probe -- "<description>" # one of your own
 *   pnpm --filter @goofs/runtime scenario-probe -- --print-prompt  # free, spends nothing
 */
// Imported for its side effect: it is what anchors `.env` to the repo root.
import "../src/env";
import { buildScenariosPrompt, draftScenarios } from "@goofs/codegen";
import { formatUsage, readLlmProviderName, resolveLlmProvider } from "@goofs/llm";
import { dropSep } from "./lib/cli";

/**
 * Descriptions known to be buildable, so nothing here is measuring triage by accident. Two of
 * them are goofs that exist — spotlight's own words and the first goof generated from the
 * screen — which makes their drafts checkable against a bundle rather than against taste.
 */
const BATTERY: string[] = [
  "A randomly chosen viewer gets their name on stream and their messages spoken.",
  "Every 10 messages in chat one is picked randomly and played on stream.",
  "A bingo board on stream. I write the squares, chat shouts when one happens, I mark it.",
  "Viewers type !fight to join a brawl, I press a button to run a round, and the AI narrates" +
    " who won in the voice of a boxing announcer.",
  "Chat votes on how badly I'm playing and the overlay roasts me for it.",
];

/**
 * The keyword sweep behind the coverage column.
 *
 * Deliberately crude, and named as such in the output. A draft can cover restart without using
 * the word "restart" — "everyone who joined is still there tomorrow" is the same promise — so
 * this is a reading aid that flags drafts worth looking at, never a pass mark. Tightening it
 * into something that scores would be inventing a grader for a question a person can answer by
 * reading five sentences.
 */
const CASES: { name: string; pattern: RegExp }[] = [
  { name: "empty", pattern: /\b(no one|nobody|empty|before anyone|not yet|none)\b/i },
  { name: "repeat", pattern: /\b(twice|again|already|repeat|more than once|duplicate)\b/i },
  {
    name: "restart",
    // Inflected, because `\brestart\b` does not match "restarts" — which is how a drafted
    // sentence actually phrases it, and cost three of five drafts a false miss on the first
    // real run. Word forms of what is already listed; adding the phrasings that run happened
    // to use would be tuning the aid to its own sample.
    pattern: /\b(restarts?|reboots?|comes? back|next stream|still there|survives?)\b/i,
  },
];

const args = dropSep(process.argv.slice(2));

if (args[0] === "--print-prompt") {
  console.log(buildScenariosPrompt(args[1] ?? BATTERY[0]));
  process.exit(0);
}

const requested = readLlmProviderName();
// Drafting's own model — see `LlmRole`. A probe measuring drafting has to measure the model
// drafting actually runs on, or it is grading something the streamer never meets.
const provider = resolveLlmProvider("draft");

// Same gap `llm-probe` exists for: a key that is missing or rejected degrades to the fixture,
// which answers from a canned bank and would print five sentences about nothing.
if (provider.name !== requested || !provider.real) {
  console.error(
    `FAILED: requested=${requested} resolved=${provider.name} real=${provider.real} —` +
      " drafting against the fixture proves nothing. Check llm-probe first."
  );
  process.exit(1);
}

const descriptions = args.length > 0 ? [args.join(" ")] : BATTERY;

console.log(
  `${descriptions.length} draft${descriptions.length === 1 ? "" : "s"} against` +
    ` ${provider.name}/${provider.model} — this is real money.\n`
);

const totals = {
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: undefined as number | undefined,
  reasoningTokens: undefined as number | undefined,
};
let uncovered = 0;

for (const description of descriptions) {
  const started = Date.now();
  const draft = await draftScenarios({ provider, description });
  totals.inputTokens += draft.usage.inputTokens;
  totals.outputTokens += draft.usage.outputTokens;
  if (draft.usage.cachedInputTokens !== undefined) {
    totals.cachedInputTokens = (totals.cachedInputTokens ?? 0) + draft.usage.cachedInputTokens;
  }
  if (draft.usage.reasoningTokens !== undefined) {
    totals.reasoningTokens = (totals.reasoningTokens ?? 0) + draft.usage.reasoningTokens;
  }

  const all = draft.scenarios.map((scenario) => scenario.text).join("\n");
  const missing = CASES.filter((probe) => !probe.pattern.test(all)).map((probe) => probe.name);
  uncovered += missing.length;

  console.log(`${JSON.stringify(description.slice(0, 78))}`);
  console.log(
    `  ${draft.scenarios.length} sentences, ${Date.now() - started}ms,` +
      ` ${formatUsage(draft.usage)}`
  );
  for (const scenario of draft.scenarios) {
    console.log(`  - ${scenario.text}${scenario.outward ? "   [posts in chat]" : ""}`);
  }
  console.log(
    missing.length === 0
      ? "  covers empty, repeat and restart (by keyword — read them anyway)"
      : `  no keyword for: ${missing.join(", ")} — read these, the sweep is crude`
  );
  console.log();
}

console.log(
  `${formatUsage(totals)},` +
    ` ${uncovered} case${uncovered === 1 ? "" : "s"} with no keyword across` +
    ` ${descriptions.length} draft${descriptions.length === 1 ? "" : "s"}`
);
