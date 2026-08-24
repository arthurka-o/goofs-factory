import {
  BUNDLE_CAPABILITIES,
  BUNDLE_CONTROLS,
  BUNDLE_ENTRY,
  BUNDLE_STATE,
  BUNDLE_TEST,
  BUNDLE_VIEW,
  type GoofBundleFiles,
} from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import { contractSurface } from "./surface";
import { CONTRACT_FILE, contractModuleSource } from "./typecheck";
import { formatValidationProblems, type ValidationProblem } from "./validate";

/**
 * What the model is told, and why it is told in this order.
 *
 * The system half is byte-identical for every generation and every repair round of every
 * goof, so a vendor's prompt cache sees the same prefix each time and only the description or
 * the failing bundle is new. That is worth more than it looks: a repair loop runs the same
 * ~12k tokens of contract three or four times per goof.
 *
 * Two of the four sections are *derived* rather than written — the platform surface comes out
 * of the packages themselves and the worked example is a real bundle read off disk — so the
 * prompt cannot describe a contract that no longer exists.
 */

export interface WorkedExample {
  /** Plain language, the way a streamer would ask for it. */
  description: string;
  files: GoofBundleFiles;
}

/**
 * The judgement that has no type to live in.
 *
 * Everything here is either mechanically enforced somewhere (and repeated so the model does
 * not have to discover it through a failed round) or a decision recorded in the docs and the
 * two hand-written bundles. Nothing here is speculation about what models get wrong: the
 * Implementation Plan asks for this section to be *derived from bundles that actually went
 * wrong*, and none have gone wrong yet because none have been generated. This is the
 * pre-evidence version and should be rewritten against real failures once the request log
 * has some, rather than grown by guessing.
 */
const AUTHORING_RULES = `
## How a goof is written

**Everything you may do arrives as \`goof\`.** The context object is passed into \`start\`.
Never import the platform, never reach for a global, never open your own door to the network
or the disk. The only imports allowed anywhere in a bundle are \`@goofs/goof-sdk\`,
\`@goofs/overlay-primitives\`, and the bundle's own files by relative path with no extension.

**Declare exactly what you reach for.** \`capabilities.ts\` lists the capabilities \`logic.ts\`
actually uses, and nothing it does not. An empty array is a real declaration and the right one
for a goof that touches nothing external. \`chat:send\` posts into the channel under the
streamer's own account, where viewers cannot tell it from something they typed — only declare
it when talking in the streamer's name is the point of the goof, not as a way to announce
something the overlay already shows.

**State is the whole input to the overlay.** Publish what the view renders and nothing else —
no audio urls, no \`speaking\` flags, no derived values the view can compute. \`publish\`
replaces each top-level key you pass, so publish a whole array to change one element of it.

**Controls are published, and re-published.** Declare them at startup, then declare the whole
list again whenever what the panel should show has changed — that is normal, not exceptional.
A board's marks and labels live in the declaration itself.

**When the goof owns the truth a control edits, write it back** with \`controls.set\`.
A text field that edits something the goof also changes by other means goes stale otherwise:
the field keeps showing what the streamer last typed while the goof says something else.

**Give a control a \`group\` when it operates the goof rather than configures it.** The panel
puts grouped controls on the desk next to the action; an ungrouped text field reads as config
and lands in the rail with the OBS url.

**Ship empty, and declare the pen.** If the content is the joke — the squares on a board, the
questions in a quiz — the streamer writes it, so a control they write it *with* is part of the
goof and not an extra. Shipping empty without one is a goof nobody can use. Do not fill the
content in with stock text, and do not let placeholder labels stand in for the editor. What the
platform owes them is that whatever they write survives a restart, which it does, because it is
state.

**Audio belongs to the platform.** Ask for text to be spoken as a named speaker and bind the
matching component in the view to the same name. Voice names are roles you invent —
\`"narrator"\`, \`"villain"\` — that the streamer binds to a real voice; never a vendor's
voice id. A \`speak\` call resolves when the line is *dispatched* and may legitimately be
dropped when every channel is busy, so never treat it as proof anyone heard it. Pass
\`{ await: true }\` only where the next line must not start until this one ends, as in a cast
reading a script.

**Ask a model for a shape when the answer is used, not spoken.** \`llm.generateObject\` with a
descriptor returns typed data; \`llm.complete\` is for when the text itself is the product.
Never prompt for JSON in prose and parse it yourself.

**Nothing is guaranteed to be there.** \`pool.pickRandom\` returns null on an empty pool, which
is the ordinary state of a goof nobody has opted into yet — not an error. Handle it and say so
through \`goof.log\`.

**Views render through the primitives.** Compose \`Stage\`, \`Anchor\` and the component
vocabulary. Position with anchors, never coordinates. Every colour, size, space and duration is
a token reference — a raw hex value or a pixel literal is how a design system dies, and it is
rejected at validation. Return \`null\` when there is nothing to show; the overlay is
transparent and sits on top of the streamer's scene.

**Dice and clocks come from \`goof\`.** \`goof.random()\` and \`goof.now()\` replace
\`Math.random\`, \`Date.now\` and \`new Date()\`, so that the tests you write can seed the
sequence and hold the clock still instead of asserting something that only usually holds. A view
has neither: it renders what its state carries. All three are rejected at validation.

**Chat is filtered before you see it.** Do not filter it again.

**Test the goof, not the code you wrote.** \`${BUNDLE_TEST}\` drives a goof the way the
streamer and chat do — press a control, post a message, read the published state — and it runs
before the goof is kept. Everything else that checks your work is static, and a goof that does
the wrong thing correctly passes all of it: a board that cannot be marked typechecks fine.

Write a case per thing the streamer asked for, name it as the sentence it asserts, and assert
what the overlay would show. Pin the draws with \`test.random\` whenever the outcome depends
on chance — an assertion that is only usually true is worse than none, because it can pass on
a rerun of code that is still broken.
`.trim();

const FILE_CONTRACT = `
## What you produce

A bundle of files. Exact names, exact exports:

| file | exports |
|---|---|
| \`${BUNDLE_STATE}\` | \`State\` (a type) and \`initialState: State\` |
| \`${BUNDLE_CONTROLS}\` | \`controls: ControlDescriptor[]\` — the first declaration, before the goof runs |
| \`${BUNDLE_ENTRY}\` | a **default** export \`start(goof: GoofContext<State>)\`, optionally returning a cleanup function |
| \`${BUNDLE_CAPABILITIES}\` | \`capabilities: GoofCapabilityManifest\` |
| \`${BUNDLE_VIEW}\` | a **default** export \`View({ state, controls }: GoofViewProps<State>)\` — optional |
| \`${BUNDLE_TEST}\` | a **default** export \`GoofTestCase<State>[]\` — optional, and always worth writing |

Two are optional. Leaving out \`${BUNDLE_VIEW}\` is a real choice: a goof with no overlay
presence is legitimate, and the overlay renders nothing for it. Omit either by answering with
an empty string.

The platform compiles this module against your bundle. You do not write it and cannot change
it, but every error it reports is yours to fix:

\`\`\`ts
// ${CONTRACT_FILE}
${contractModuleSource().trim()}
\`\`\`
`.trim();

function renderBundle(files: GoofBundleFiles): string {
  return Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, contents]) => `\`\`\`ts\n// ${path}\n${contents.trim()}\n\`\`\``)
    .join("\n\n");
}

/**
 * The system prompt: role, rules, the platform's real type surface, and one bundle that
 * works.
 *
 * The worked example is an argument passed in rather than a constant read off disk, because
 * *which* example is shown is a real decision with a real cost — it is the strongest signal in
 * the prompt, and a goof generated beside spotlight will look like spotlight. It also has to
 * stay a decision: once definitions live in a library, the example worth showing is one near
 * what was asked for, not whichever bundle happened to be checked into the repo.
 */
export function buildSystemPrompt(example: WorkedExample): string {
  return `
You write **goofs**: small interactive bits that run on a live Twitch stream. A streamer
describes what they want in their own words and you produce the code for it.

A goof is not an app. It runs beside a stream the streamer is already busy running, so it is
operated from a control panel with a few controls on it, it shows what it needs to on a
transparent overlay, and it keeps whatever it knows across a restart without being asked.

${FILE_CONTRACT}

${AUTHORING_RULES}

## The platform

Everything below is the real type surface of the two packages a bundle may import. It is
generated from those packages, so it is what is actually there.

\`\`\`ts
${contractSurface()}
\`\`\`

## A complete bundle

Asked for: "${example.description}"

${renderBundle(example.files)}
`.trim();
}

/**
 * The sentences the streamer approved, and what a bundle owes them.
 *
 * This is the description with its ambiguity already resolved — by a draft the streamer read,
 * corrected, and agreed to. Where the two disagree the sentences win, because they are the
 * half that a person actually looked at.
 *
 * **Each one becomes the name of the case that asserts it**, verbatim. That is the whole of
 * plain-language failure reporting: a failing round reports *"Rerolling before anyone has
 * joined does nothing"* rather than an assertion diff, so the streamer can restate the
 * sentence that broke instead of reading a compiler at someone who cannot act on it. Verbatim
 * rather than "close enough" so the binding is checkable — see `validate.ts`.
 */
function renderScenarios(scenarios: Scenario[]): string {
  const outward = scenarios.some((scenario) => scenario.outward);

  return `
## What it must do

The streamer was shown these sentences and approved them. They are what this goof is, and they
are more specific than the description above — where the two disagree, follow the sentences.

${scenarios.map((scenario) => `- ${scenario.text}`).join("\n")}

Write one case in \`${BUNDLE_TEST}\` per sentence, and **name it with that sentence exactly**,
character for character. Extra cases beyond these are welcome; the named ones are the goof's
acceptance criteria and a name that does not match its sentence is a failure nobody can read.

${
  outward
    ? "One of those sentences has the goof posting in the streamer's own chat, so this bundle" +
      " declares `chat:send` and the sentence is the licence for it."
    : "None of those sentences has the goof posting in the streamer's own chat, so this bundle" +
      " **must not declare `chat:send`**. Posting under their account is something the" +
      " streamer agreed to sentence by sentence, and they have not agreed to it here."
}
`.trim();
}

/** The user turn for a first attempt: the description, and what was approved from it. */
export function buildGenerationPrompt(description: string, scenarios: Scenario[] = []): string {
  const asked = `Write the bundle for this goof.\n\n"${description.trim()}"`;
  return scenarios.length === 0 ? asked : `${asked}\n\n${renderScenarios(scenarios)}`;
}

/**
 * The user turn for a repair round.
 *
 * The whole bundle goes back rather than a diff or the failing file alone: the files are one
 * unit and most real failures are a disagreement *between* two of them, so a model shown only
 * `logic.ts` will fix the symptom there rather than the state type that caused it.
 */
export function buildRepairPrompt(
  description: string,
  files: GoofBundleFiles,
  problems: ValidationProblem[],
  scenarios: Scenario[] = []
): string {
  return `
The bundle you wrote for this goof does not pass validation.

"${description.trim()}"
${scenarios.length === 0 ? "" : `\n${renderScenarios(scenarios)}\n`}
${renderBundle(files)}

## Problems

${formatValidationProblems(problems)
  .map((line) => `- ${line}`)
  .join("\n")}

Fix the cause rather than the symptom, and answer with the complete bundle again — every
file, including the ones you did not change.
`.trim();
}
