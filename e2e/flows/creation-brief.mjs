import { startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, expectRpcError, tempDir, waitFor } from "../lib/util.mjs";
import { writeScripts } from "./creation-flow.mjs";

export const goal = {
  description: "When someone scores, make a guy yell “GOAL!”",
  voice: "Use text-to-speech.",
  signal: "I press the Goal button in Studio. Audio only.",
  plan: {
    name: "Goal Announcer",
    input: { kind: "button", value: "Goal", quote: "press the Goal button" },
    effect: { kind: "tts", quote: "text-to-speech" },
    line: "GOAL!", viewerOverlay: false,
  },
};

export function conversation(desktop) {
  async function settled(id) {
    return waitFor(async () => {
      const job = await desktop.rpc("creation.get", { jobId: id });
      return job.stage !== "interpreting" && job;
    }, { timeout: 15000, label: "a settled conversation turn" });
  }
  const action = (method, job, extra) => desktop.rpc("creation." + method, { jobId: job.id, ifUpdatedAt: job.updatedAt, ...extra });
  return {
    start: async description => settled((await desktop.rpc("creation.start", { description })).id),
    feedback: async (job, message, choiceIndex) => settled((await action("feedback", job, { message, choiceIndex })).id),
    approve: job => action("approve", job),
    narrow: async job => settled((await action("narrow", job)).id),
    settled,
  };
}

export async function checkBrief() {
  const profile = tempDir("goofs-brief-");
  const { description, signal, voice, plan } = goal;
  const ask = { question: "How should he shout?", choices: [
    { label: voice, description: "Use your configured voice." },
    { label: "Play my own recording", description: "Attach your clip in Configure." },
  ], line: plan.line, name: plan.name };
  const invalid = { outcome: "approved", approval: true };
  const correction = "Actually, use chat only. Say “NICE!” when someone types !nice.";
  const changes = { input: { kind: "chat", value: "!nice", quote: "types !nice" }, line: "NICE!" };
  const series = [
    ask, { ...plan, input: { kind: "event", value: "game.goal", quote: "someone scores" }, expectPrompt: [voice] },
    invalid, { ...invalid, expectPrompt: ["Correction for contribution", signal] },
  ];
  let desktop = await startDesktop({ profile, env: writeScripts(profile, { conversation: series }) });
  try {
    let c = conversation(desktop);
    const first = await c.start(description);
    assert(first.stage === "brainstorming" && !first.contract && first.conversation === "briefV1", "a question starts a pinned conversation");
    const trigger = await c.feedback(first, voice);
    assert(trigger.stage === "brainstorming" && !trigger.error && !trigger.contract &&
      trigger.result.decisions.effect.quote === "text-to-speech" && trigger.result.review.at(-1).choices.length === 2,
      "an unobservable goal needs a trigger while retaining the voice");
    await expectRpcError(c.approve(trigger), "invalid_state");
    const failed = await c.feedback(trigger, signal);
    assert(failed.error?.tag === "invalid_interpret" && failed.result.retryAnswer === signal, "a malformed correction leaves the answer editable");
    assertEqual(failed.result.review, trigger.result.review, "a rejected model contribution appends no messages");
    await desktop.close({ keepProfile: true });
    const conversationReplies = [
      { input: plan.input, viewerOverlay: false, expectPrompt: [voice, "GOAL!", signal] },
      { reply: "It uses your configured voice." },
      { ...changes, expectPrompt: [correction, "text-to-speech"] },
      invalid, invalid,
      { line: "BRAVO!", expectPrompt: ["BRAVO!", "!nice"] },
      { limit: "I can’t read game pixels.", omitted: "Automatic detection", alternative: "Press a Goal button and use text-to-speech to say GOAL!." },
      { ...plan, input: { ...plan.input, quote: "Press a Goal button" } },
      { ...plan, effect: { kind: "tts", quote: "a guy" }, input: undefined },
      { ...plan, input: { ...plan.input, quote: "someone scores" } },
      { ...plan, input: { kind: "event", value: "twitch.redemption", quote: "someone scores" } },
      { ...plan, input: { kind: "chat", value: "GOAL", quote: "yell “GOAL!”" } },
    ];
    desktop = await startDesktop({ profile, env: writeScripts(profile, { conversation: conversationReplies }) });
    c = conversation(desktop);
    const restored = await c.settled(failed.id);
    assertEqual(restored.result, failed.result, "restart preserves exact pending decisions and retry");
    const ready = await c.feedback(restored, signal);
    assert(ready.stage === "awaiting_contract" && ready.contract.items[0].example.direct && !ready.contract.approvedAt &&
      ready.contract.items[0].text.includes("GOAL!") && ready.result.review.filter(m => m.text === signal).length === 1,
      "the concrete example comes from the same fields as the unapproved card");
    const answered = await c.feedback(ready, "Will chat hear it?");
    assertEqual(answered.contract, ready.contract, "a question changes no behaviour");
    await expectRpcError(c.approve(ready), "conflict");
    const changed = await c.feedback(answered, correction);
    const item = changed.contract.items[0];
    assert(item.id === "item-1" && changed.contract.revision === 2 && !changed.contract.approvedAt &&
      !item.text.includes("button") && item.text.includes("NICE!") && item.example.input.value === "!nice" &&
      item.example.effect.value === "NICE!" && changed.result.decisions.effect.turn === ready.result.decisions.effect.turn,
      "one correction updates trigger and words together, keeping the settled voice and stable item ID");
    await expectRpcError(c.approve(answered), "conflict");
    await expectRpcError(c.feedback(answered, "a late answer"), "conflict");
    const retry = await c.feedback(changed, "Say BRAVO!");
    assert(retry.result.retryAnswer === "Say BRAVO!" && retry.stage === "awaiting_contract" && retry.error &&
      retry.contract.revision === 2 && retry.contract.items[0].text === item.text, "failed plan edits keep the prior version");
    const final = await c.feedback(retry, "Please say BRAVO! instead.");
    assert(final.contract.revision === 3 && final.contract.items[0].example.effect.value === "BRAVO!" &&
      !final.result.review.some(m => m.text === "Say BRAVO!"), "only the edited retry is committed");
    const limited = await c.start("Use pixels to know when to announce a goal.");
    assert(limited.stage === "blocked" && !limited.contract, "a narrower alternative needs a separate choice");
    const narrowed = await c.narrow(limited);
    assert(narrowed.stage === "awaiting_contract" && !narrowed.contract.approvedAt, "accepting a supported alternative does not approve it");
    const missing = await c.start(description);
    assert(missing.stage === "brainstorming" && !missing.contract, "a request for a guy speaking is not evidence for TTS");
    const invented = await c.feedback(missing, voice);
    assert(invented.stage === "brainstorming" && !invented.contract, "someone scores is not evidence for an invented button");
    for (const kind of ["redemption", "chat"]) {
      const wrong = await c.feedback(await c.settled(missing.id), "I mean when someone scores.");
      assert(!wrong.error && wrong.stage === "brainstorming" && !wrong.contract && !wrong.result.decisions.input,
        "an external goal is not evidence for a " + kind + " input");
    }
    const { events } = await desktop.rpc("creation.events", { jobId: failed.id });
    const calls = events.filter(e => e.kind === "model_call");
    assert(calls.every(e => e.payload.interface === "briefV1" && e.payload.finishReason && e.payload.durationMs >= 0),
      "every attempt records its format, finish reason and timing");
    assert(!events.some(e => ["contract_approved", "acceptance_frozen", "build_started"].includes(e.kind)), "model replies cannot advance past approval");
  } finally { await desktop.close(); }
}

export async function checkLongBrief() {
  const profile = tempDir("goofs-long-brief-");
  const replies = [
    { question: "What should I say?" },
    { question: "How should the line be spoken?", line: "NICE!" },
    { question: "Any other request?", effect: { kind: "tts", quote: "text-to-speech" } },
    ...Array.from({ length: 14 }, (_, i) => ({ question: "Anything else about round " + i + "?" })),
    { input: goal.plan.input, viewerOverlay: false, expectPrompt: ["NICE!", "text-to-speech", "press the Goal button"] },
  ];
  const desktop = await startDesktop({ profile, env: writeScripts(profile, { conversation: replies }) });
  try {
    const c = conversation(desktop);
    let job = await c.start("I want an announcer.");
    for (const answer of ["Say NICE!", goal.voice, ...Array.from({ length: 14 }, (_, i) => `Keep round ${i}.`), goal.signal]) {
      job = await c.feedback(job, answer);
    }
    assert(job.result.review.length > 24 && job.contract?.items[0].example.effect.value === "NICE!" && job.result.decisions.effect.turn === 4,
      "settled source and exact words survive outside the recent message window");
  } finally { await desktop.close(); }
}

async function checkContributionShape() {
  const profile = tempDir("goofs-json-brief-");
  const description = "Press the Goal button and use text-to-speech to say GOAL! once.";
  const propose = { ...goal.plan, input: { ...goal.plan.input, quote: "Goal button" } };
  const invalid = [
    "", JSON.stringify([propose]), JSON.stringify({ ...propose, approved: true }),
    JSON.stringify({ outcome: "approved", ...propose }), JSON.stringify({ toolCalls: [] }),
    JSON.stringify(propose) + JSON.stringify(propose), "Here it is: " + JSON.stringify(propose),
  ];
  const creation = { conversation: invalid.flatMap(text => [
    { text, expectSystem: ["Return one JSON object"] },
    { text: "```json\n" + JSON.stringify(propose) + "\n```", expectPrompt: ["Correction for contribution"] },
  ]) };
  const d = await startDesktop({ profile, env: writeScripts(profile, creation) });
  try {
    for (const _ of invalid) {
      const job = await conversation(d).start(description);
      const { events } = await d.rpc("creation.events", { jobId: job.id });
      assert(job.stage === "awaiting_contract" && !job.contract.approvedAt &&
        events.filter(e => e.kind === "interpret_rejected").length === 1 && job.result.briefTurns.length === 1,
        "an invalid or extra object cannot set approval or duplicate a turn");
    }
  } finally { await d.close(); }
}

async function checkEvidence() {
  const profile = tempDir("goofs-evidence-");
  const tea = "When chat says !Tea use text-to-speech to say Tea time! once.";
  const input = {kind: "chat", value: "!Tea", quote: "when chat says !tea"};
  const rule = { input, effect: {kind: "tts"}, line: "Tea time!", viewerOverlay: false };
  const duplicate = { id: "item-1", text: "The command says Tea time!", outward: true };
  const series = [
    { ...rule, items: [duplicate] },
    { ...rule, expectPrompt: ["Correction for items"] },
    { line: "Cheers!", changes: [duplicate] },
    { line: "Cheers!", expectPrompt: ["Correction for changes"] },
    { condition: "a delay of two seconds", changes: [{ ...duplicate, text: "After !Tea wait two seconds before saying Cheers!" }] },
    { ...rule, input: { ...input, value: "!tea" } },
    { ...rule, line: "tea time!" },
    { ...rule, expectPrompt: ["Correction for line"] },
    ...Array(3).fill({ ...goal.plan, input: { ...goal.plan.input, quote: "Goal button" } }),
    { input, effect: { kind: "tts" }, items: [{ text: "Play the uploaded recording on !Tea.", outward: true }] },
    { ...rule, input: { ...input, value: "!Te" } },
    { ...rule, line:"chat says !Tea and Tea time!", input: { ...input, quote: "chat says !Tea", value: "!Tea" } },
  ];
  const d = await startDesktop({ profile, env: writeScripts(profile, { conversation: series }) });
  try {
    const c = conversation(d);
    const first = await c.start(tea);
    assert(first.stage === "awaiting_contract" && first.result.decisions.input.quote === "When chat says !Tea" &&
      first.contract.items[0].example.direct, "restore citation casing without changing literals");
    const next = await c.feedback(first, "Make the line Cheers!");
    assert(next.contract.items[0].example.direct && next.contract.items[0].example.effect.value === "Cheers!",
      "a redundant edit gets a targeted correction, not a second behavior or lost direct check");
    const extra = await c.feedback(next, "Add a delay of two seconds.");
    assert(extra.stage === "awaiting_contract" && extra.contract.items[0].text.includes("two seconds") &&
      extra.contract.items[0].example?.direct === false && extra.contract.items[0].example.effect.value === "Cheers!", "additional behavior goes to the general suite");
    const wrong = await c.start(tea);
    assert(wrong.stage === "brainstorming" && !wrong.contract, "a different command capitalization is not approved");
    const corrected = await c.start(tea);
    assert(corrected.contract.items[0].example.effect.value === "Tea time!", "the line keeps its original case");
    for (const phrase of ["Do not use TTS.", "Use TTS or my recording.", "Should I use TTS?"]) {
      const undecided = await c.start("Press the Goal button and yell GOAL! " + phrase);
      assert(undecided.stage === "brainstorming" && !undecided.contract && !undecided.result.decisions.effect,
        "an ambiguous or negated source needs an explicit choice: " + phrase);
    }
    const clip = await c.start("When chat says !Tea play my uploaded recording.");
    assert(clip.contract.items[0].example.effect.kind === "clip" && clip.result.setup === "clip",
      "the requested recording overrides the model's voice guess; attaching it is setup");
    const shortened = await c.start(tea);
    assert(shortened.stage === "brainstorming" && !shortened.contract, "a command prefix is not an exact citation");
    const onlySpoken = await c.start("Use TTS to say “chat says !Tea and Tea time!” whenever somebody wins.");
    assert(onlySpoken.stage === "brainstorming" && !onlySpoken.contract,
      "the spoken line cannot supply its own chat trigger");
  } finally { await d.close(); }
}

async function checkChosenIdea() {
  const profile = tempDir("goofs-chosen-idea-");
  const description = "Pitch two silent overlays for chat. Give each a command.";
  const options = [
    { label: "Goose Stampede", description: "Chat types !goose for a flock of geese." },
    { label: "Bounce Meter", description: "Chat types !boing to drop a bouncy ball. Each viewer gets a different color. When the balls reach the top, clear them and keep the high score in the private control panel." },
  ];
  const question = { question: "Which gag should I build?", choices: options };
  const proposal = command => ({ name: "Bounce Meter", viewerOverlay: true,
    input: { kind: "chat", quote: command, value: command },
    items: [{ text: "Each exact " + command + " adds another ball.", outward: false }] });
  const reply = options[1].label;
  const creation = { conversation: [question, proposal("!boing"), question, proposal("!goose"), question, proposal("!boing")] };
  const d = await startDesktop({ profile, env: writeScripts(profile, creation) });
  try {
    const c = conversation(d);
    const asked = await c.start(description);
    await expectRpcError(c.feedback(asked, reply, 0), "conflict");
    const chosen = await c.feedback(asked, reply, 1);
    assert(chosen.contract?.items[0].example.input.value === "!boing" && !chosen.contract.approvedAt &&
      chosen.result.review.at(-1).text === reply && chosen.result.review.at(-1).choiceIndex === 1 &&
      chosen.result.review.at(-1).chosenDetail === options[1].description,
      "the selected description supplies its literal command without changing the displayed answer");
    const unpicked = await c.feedback(await c.start(description), reply, 1);
    assert(unpicked.stage === "brainstorming" && !unpicked.contract, "an unselected suggestion is not evidence");
    const typed = await c.feedback(await c.start(description), reply);
    assert(typed.stage === "brainstorming" && !typed.contract, "a typed answer is not a click on the suggestion");
  } finally { await d.close(); }
}

async function checkChosenEdit() {
  const profile = tempDir("goofs-chosen-edit-");
  const plan = {
    name: "Spotlight", input: { kind: "button", value: "Show", quote: "press Show" }, viewerOverlay: true,
    items: [{ text: "Press Show to display a star until I hide it.", outward: false }],
  };
  const ask = { question: "How long should the star stay?", choices: [
    { label: "Briefly", description: "Hide it after two seconds." },
    { label: "Longer", description: "Hide it after ten seconds." },
  ] };
  const changed = { id: "item-1", text: "Press Show to display a star for two seconds.", outward: false };
  const confirmation = { reply: "Done, the star now disappears automatically." };
  const conversationScript = [
    plan, ask, confirmation,
    { changes: [changed], expectPrompt: ["Correction for reply", `chosenDetail: ${ask.choices[0].description}`] },
    ask, confirmation, confirmation,
  ];
  const d = await startDesktop({ profile, env: writeScripts(profile, { conversation: conversationScript }) });
  try {
    const c = conversation(d);
    const original = await c.start("When I press Show, display a star until I hide it.");
    const asked = await c.feedback(original, "Make it disappear automatically.");
    const edited = await c.feedback(asked, "Briefly", 0);
    assert(edited.contract.revision === 2 && edited.contract.items[0].text === changed.text &&
      !edited.result.requiresAnswer && !edited.contract.approvedAt, "a selected edit must change the plan, not just the reply");
    const again = await c.feedback(edited, "Change the duration.");
    const failed = await c.feedback(again, "Longer", 1);
    assertEqual(failed.contract, edited.contract, "two unsupported confirmations keep the last valid plan");
    assert(failed.error?.tag === "invalid_interpret" && failed.result.retryChoice === 1,
      "the selection survives a failed correction");
    await expectRpcError(c.approve(failed), "invalid_state");
  } finally { await d.close(); }
}

async function checkSourceIntent() {
  const profile = tempDir("goofs-intent-source-");
  const button = { ...goal.plan, input: { ...goal.plan.input, quote: "Goal button" } };
  const prompts = [
    ["Press the Goal button and yell GOAL! Do not use any text-to-speech.", "ask"],
    ["Press the Goal button and yell GOAL! Use TTS, not my uploaded recording.", "speech"],
    ["Could you make the Goal button say GOAL! using text-to-speech?", "speech"],
    ["When I press the Goal button announce GOAL! Can you recommend TTS?", "ask"],
    ["On Goal button press yell GOAL! Use a recording, not a synthesized voice.", "clip"],
    ["Goal button: озвучь GOAL! синтезом речи, без моей записи.", "speech"],
    ["Goal button: скажи GOAL! с помощью синтеза речи.", "speech"],
    ["Press the Goal button and yell GOAL! Use my own recording instead of TTS.", "clip"],
    ["Press the Goal button and yell GOAL! Use TTS rather than my uploaded voice clip.", "speech"],
    ["Press the Goal button to say GOAL! Replace TTS with my own recording.", "clip"],
    ["Press the Goal button to say GOAL! Use TTS or my uploaded recording.", "ask"],
  ];
  const approved = text => ({ text, outward: true });
  const conversationTurns = prompts.map(([text, expected]) => expected === "clip" ?
    { ...button, items: [approved(text)] } : button);
  const d = await startDesktop({ profile, env: writeScripts(profile, { conversation: conversationTurns }) });
  try {
    const c = conversation(d);
    for (const [description, expected] of prompts) {
      const job = await c.start(description);
      const actual = job.stage === "brainstorming" && !job.error && !job.contract ? "ask" :
        job.contract?.items[0].example?.effect.kind;
      assertEqual(actual, expected, "source evidence: " + description);
    }
  } finally { await d.close(); }
}

async function checkSourceSwap() {
  const profile = tempDir("goofs-audio-swap-");
  const button = { ...goal.plan, input: { ...goal.plan.input, quote: "Goal button" } };
  const proposal = { additions: [{ text: "Each exact !next says NEXT! with TTS.", outward: true }] };
  const newInput = { kind: "chat", value: "!next", quote: "exact !next" };
  const creation = { conversation: [
    button, { effect: { kind: "clip" }, line: "GOAL!" }, { effect: { kind: "tts" }, line: "Wow!" },
    proposal, { ...proposal, input: newInput, line: "NEXT!", effect: { kind: "tts" }, expectPrompt: ["Correction for additions"] },
  ] };
  const d = await startDesktop({ profile, env: writeScripts(profile, creation) });
  try {
    const c = conversation(d);
    const start = await c.start("Use TTS to say GOAL! when I press the Goal button.");
    const clip = await c.feedback(start, "Use my uploaded voice clip instead of text-to-speech. Keep everything else.");
    assert(clip.contract?.items[0].example.effect.kind === "clip" && clip.contract.items[0].example.direct &&
      clip.result.setup === "clip", "switching only the source preserves the approved trigger and once-per-press check");
    const speech = await c.feedback(clip, "Switch from the recording to TTS, saying Wow! just once per press.");
    assert(speech.contract?.items[0].example.effect.value === "Wow!" && speech.contract.items[0].example.direct &&
      speech.result.setup !== "clip", "switch back to the fixed speech check without leaving a recording reminder");
    const more = await c.feedback(speech, "Keep that. Also say NEXT! on the exact !next chat command via TTS.");
    assertEqual(more.contract.items.map(i => [i.example.input.value, i.example.effect.value]), [["Goal","Wow!"],["!next","NEXT!"]],
      "a second approved trigger has its own effect, even when the first proposal omitted those fields");
  } finally { await d.close(); }
}

async function checkMixedSourceSwitch() {
  const profile = tempDir("goofs-audio-edit-");
  const input = { kind: "chat", value: "!bite", quote: "exact chat message !bite" };
  const draft = { input, viewerOverlay: false, effect: { kind: "clip" },
    summary: "Play the uploaded recording. This is a second sentence that would get cut off halfway through.",
    items: [{ text: "Each exact !bite plays a recording once.", outward: true }, { text: "Show no graphics." }] };
  const swap = { effect: { kind: "tts" }, line: "Crunch.",
    additions: [{ text: "Each exact !bite says Crunch. via TTS.", outward: true }] };
  const d = await startDesktop({ profile, env: writeScripts(profile, { conversation: [draft, swap] }) });
  try {
    const c = conversation(d);
    const start = await c.start("Play my recording once for each exact chat message !bite. No graphics.");
    assertEqual(start.contract.cardDescription, "Play the uploaded recording.", "a long summary ends on a complete sentence");
    const edit = await c.feedback(start, "Keep !bite but switch from the recording to TTS. Say “Crunch.” once.");
    assertEqual(edit.contract.items.map(i => [i.id, i.example?.effect]), [
      ["item-1", { kind: "speech", value: "Crunch." }], ["item-2", undefined],
    ], "a recording replaced by speech does not survive next to the newly requested sound");
    assert(edit.result.setup !== "clip" && !edit.contract.approvedAt && edit.result.addedIds.length === 0 &&
      edit.result.changedIds[0] === "item-1", "the setup reminder and approval refer only to the corrected source");
  } finally { await d.close(); }
}

async function checkProvisionalQuestion() {
  const profile = tempDir("goofs-question-proposal-");
  const input = {kind: "command", value: "!submit", quote: "!submit followed by the question"};
  const items = [{text: "Create a prediction for every message.", outward: true}];
  const project = {input, items, effect: {kind: "twitch.prediction.manage", value: "create"}};
  const d = await startDesktop({ profile, env: writeScripts(profile, { conversation: [
    project,
    { input, items, question: "How do you pick a chatter?", expectPrompt: ["Correction for effect", "effect.quote"] },
  ] }) });
  try {
    const job = await conversation(d).start("Create a Twitch prediction. The chosen chatter sends !submit followed by the question and both options.");
    const receipt = job.result.briefTurns?.[0];
    assert(job.stage === "brainstorming" && !job.error && !job.contract && job.result.decisions.input.value.value === "!submit" &&
      receipt?.fields?.question && !receipt.fields.items && !job.result.decisions.effect,
      "a question keeps a real trigger but gives no authority to speculative outward actions");
    await expectRpcError(conversation(d).approve(job), "invalid_state");
  } finally { await d.close(); }
}

async function checkChangingSource() {
  const profile = tempDir("goofs-change-source-");
  const rule = text => ({ id: "item-1", text, outward: true });
  const conversationTurns = [
    { ...goal.plan, input: { ...goal.plan.input, quote: "Goal button" } },
    { condition: "my recording", changes: [rule("Use my recording instead of TTS when I press Goal.")] },
    { changes: [rule("Press Goal to play my recording.")] },
    { ...goal.plan, input: { ...goal.plan.input, quote: "Goal button" } },
    { ...goal.plan, input: { ...goal.plan.input, quote: "Goal button" }, condition: "once per stream",
      items: [{ text: "The first Goal press per stream says GOAL! via TTS.", outward: true }], expectPrompt: ["Correction for items"] },
  ];
  const d = await startDesktop({ profile, env: writeScripts(profile, { conversation: conversationTurns }) });
  try {
    const c = conversation(d);
    const start = await c.start("Use TTS to say GOAL! when I press the Goal button.");
    assert(start.contract.items[0].example.effect.kind === "speech", "the reviewed rule starts with synthetic speech");
    const clip = await c.feedback(start, "Use my recording instead.");
    assert(clip.result.setup === "clip" && clip.contract.items[0].example.effect.kind === "clip",
      "a source change updates the example and its setup together");
    const edit = await c.feedback(clip, "Make that sentence shorter.");
    assertEqual(edit.contract.items[0].example, clip.contract.items[0].example,
      "editing the wording keeps the input and effect checks");
    const limited = await c.start("Use TTS to say GOAL! once per stream when I press the Goal button.");
    assert(limited.stage === "awaiting_contract" && !limited.contract.items[0].example.direct,
      "once per stream is not the same as once per press");
  } finally { await d.close(); }
}

async function checkSpeechCondition() {
  const profile = tempDir("goofs-conditional-speech-");
  const description = "Read “Done!” via TTS when !done is typed in chat. Wait thirty seconds before allowing it to play again.";
  const base = {
    name: "Done", input: { kind: "chat", quote: "when !done is typed in chat", value: "!done" },
    viewerOverlay: false, items: [
      { text: "Each exact !done in chat speaks Done! via TTS.", outward: true },
      { text: "Ignore further requests for thirty seconds after the last playback.", outward: false },
    ],
  };
  const full = { ...base, effect: { kind: "tts" }, line: "Done!" };
  const creation = { conversation: [
    { ...full, condition: '"Wait thirty seconds before allowing it to play again."' },
    base, { ...full, expectPrompt: ["Correction for effect", "line", "condition"] },
    { ...full, line: undefined }, { ...full, expectPrompt: ["Correction for line", "exact spoken words"] },
  ] };
  const d = await startDesktop({ profile, env: writeScripts(profile, creation) });
  try {
    for (let i = 0; i < 3; i++) {
      const job = await conversation(d).start(description);
      const item = job.contract?.items[0];
      assert(job.stage === "awaiting_contract" && item?.example.effect.value === "Done!" &&
        !item.example.direct && job.contract.items[1].text === base.items[1].text,
        "an explicit user cooldown and its displayed rule must keep generated acceptance tests: " + JSON.stringify(job.error));
    }
  } finally { await d.close(); }
}

async function checkEligibility() {
  const profile = tempDir("goofs-eligibility-");
  const button = { ...goal.plan, input: { ...goal.plan.input, quote: "Goal button" } };
  const chat = { kind: "chat", value: "", quote: "a chat command" };
  const slow = "Wait two seconds before saying GOAL! via TTS when I press the Goal button.";
  const audio = { kind: "audio.play", quote: "play a bell" };
  const mixed = { input: button.input, viewerOverlay: true, effect: audio, items: [
    { text: "Press Goal to show a trophy.", outward: false }, { text: "Play the bell.", outward: false },
  ] };
  const sequence = [
    button, { effect: { kind: "tts" } },
    { ...button, input: chat }, { input: { ...chat, value: "!YES", quote: "!YES" } },
    button, { ...button, condition: "Wait two seconds", items: [{ text: slow, outward: true }], expectPrompt: ["Correction for items"] },
    mixed, { ...mixed, items: [mixed.items[0], { ...mixed.items[1], outward: true }], expectPrompt: ["Correction for items"] },
    button,
  ];
  const d = await startDesktop({ profile, env: writeScripts(profile, { conversation: sequence }) });
  try {
    const c = conversation(d);
    const ready = await c.start("Use TTS to say GOAL! with the Goal button.");
    const declined = await c.feedback(ready, "Actually, don't use TTS.");
    assert(declined.stage === "awaiting_contract" && declined.result.requiresAnswer && !declined.result.decisions.effect,
      "a new retraction reopens the source decision rather than falling back to an old selection");
    await expectRpcError(c.approve(declined), "invalid_state");
    const unnamed = await c.start("Use a chat command to say GOAL! via TTS.");
    const named = await c.feedback(unnamed, "!YES");
    assert(unnamed.stage === "brainstorming" && !unnamed.error && !unnamed.contract &&
      named.contract.items[0].example.input.value === "!YES", "choosing a command needs an exact message");
    const delay = await c.start(slow);
    assert(delay.contract.items[0].text === slow && !delay.contract.items[0].example.direct,
      "the model cannot silently collapse a delay into immediate speech");
    const bell = await c.start("When I press the Goal button show a trophy and play a bell.");
    assert(!bell.contract.items[0].outward && bell.contract.items[1].example.effect.value === "audio.play",
      "the action belongs to the sound item, not the first displayed rule");
    const notManual = await c.start("Use TTS to say GOAL! automatically. Not a Goal button or other manual input.");
    assert(notManual.stage === "brainstorming" && !notManual.contract, "a rejected Studio button cannot supply a trigger");
  } finally { await d.close(); }
}

async function checkIntentBoundaries() {
  const profile = tempDir("goofs-intent-");
  const button = { kind:"button", value:"Flag", quote:"Flag button" };
  const make = input => ({input, name:"My tracker", viewerOverlay:false, items:[{text:"Count one event privately."}]});
  const stop = quote => ({ ...make(button), effect:{kind:"obs.stream.stop", quote},
    items:[{text:"Pressing Flag ends the stream.", outward:true}] });
  const corrected = { ...make(button), expectPrompt: ["Correction for effect"] };
  const clock = value => make({kind:"clock", value, quote:"after 15 seconds"});
  const creation = { conversation: [
    make({kind:"start", value:"", quote:"Every time someone scores"}),
    make({kind:"start", value:"", quote:"the match starts"}),
    make({kind:"button", value:"Flag", quote:"expression"}),
    make({kind:"start", value:"", quote:"the goof starts"}),
    stop("Flag button"), corrected,
    stop("end my stream"), corrected,
    stop("end my stream"), corrected,
    stop("endless stream"), corrected,
    stop("stop the timer on stream"), corrected,
    stop("end my stream"), corrected,
    stop("end my stream"), corrected,
    stop("end my stream"), corrected,
    {limit:"Automatic scoring isn't available.",omitted:"game screen",alternative:"Press the Flag button to end my stream."},
    stop("end my stream"), corrected,
    stop("end my stream"),
    { ...stop("end my stream"), expectPrompt: ["Latest message"] },
    { ...make({kind:"clock",value:"30000",quote:"30 second timer"}), effect:{kind:"obs.stream.stop",quote:"end my stream"},
      items:[{text:"The 30 second timer ends the broadcast at zero.",outward:true}], expectPrompt:["Correction for input"] },
    clock("1500"), { ...clock("15000"), expectPrompt:["Correction for input"] },
  ] };
  const d = await startDesktop({ profile, env: writeScripts(profile, creation) });
  try {
    const c = conversation(d);
    for (const text of ["Every time someone scores in the game count one.", "Count when the match starts.",
      "Count each change to my facial expression."]) {
      const job = await c.start(text);
      assert(job.stage === "brainstorming" && !job.contract && !job.error, "unobserved input needs clarification: " + text);
    }
    const start = await c.start("Count one when the goof starts.");
    assert(start.contract.items[0].example.input.kind === "start", "a goof can act when it starts");
    for (const text of ["Use the Flag button for a private count.", "One private count per Flag button press. Don't end my stream.",
      "Count with the Flag button. Never automatically end my stream.",
      "Press the Flag button to count an endless stream of alerts.",
      "Press the Flag button to stop the timer on stream.",
      "When I press the Flag button, show the phrase “end my stream” privately.",
      "Count with the Flag button and display 'end my stream' in Studio.",
      "Use the Flag button to display `end my stream` privately."]) {
      const plan = await c.start(text);
      assert(plan.stage === "awaiting_contract" && !plan.contract.items[0].outward, "a trigger or negation cannot authorize a stream stop");
    }
    const offer = await c.start("Show the score using only the pixels on my game screen.");
    const limited = await c.narrow(offer);
    assert(limited.stage === "awaiting_contract" && !limited.contract.items[0].outward,
      "a model-written alternative cannot supply the streamer’s request for a broadcast stop");
    const stopPlan = await c.start("Press the Flag button to end my stream.");
    assert(stopPlan.contract.items[0].example.effect.value === "obs.stream.stop" && !stopPlan.contract.approvedAt,
      "an explicit stream stop can be proposed, not automatically approved or armed");
    const expiry = await c.start("Use a 30 second timer and end my stream at zero. The Flag button pauses it.");
    assert(expiry.contract?.items[0].example.input.kind === "clock", "a pause button cannot stand in for the countdown");
    const timing = await c.start("Increment my counter after 15 seconds.");
    assert(timing.contract.items[0].example.input.value === 15000, "a numeric delay must match the cited duration");
  } finally { await d.close(); }
}

async function checkLimitAndSetup() {
  const profile = tempDir("goofs-brief-setup-");
  const button = { ...goal.plan, input: { ...goal.plan.input, quote: "Goal button" } };
  const problem = { limit: "I can’t see the game screen.", omitted: "Automatic detection", ...button,
    items: [{ text: "Press a button instead.", outward: true }] };
  const alternative = "Use a Goal button and TTS to say GOAL!";
  const clip = { ...button, effect: { kind: "audio.play", quote: "my uploaded recording" },
    items: [{ text: "Play the uploaded recording on every press.", outward: true }] };
  const choices = [
    { label: "Синтезировать речь", description: "Использовать голос из настроек." },
    { label: "Моя запись", description: "Добавить запись в настройках гуфа." },
  ];
  const question = { question: "Как озвучить реплику?", line: "GOAL!", choices };
  const sequence = [
    problem, { ...problem, alternative }, button,
    clip, { ...clip, effect: { kind: "tts" } }, button,
    { ...question, choices: [choices[0], { ...choices[1], label: "Другой вариант" }] },
    { ...question, expectPrompt: ["Correction for choices"] }, button,
  ];
  const d = await startDesktop({ profile, env: writeScripts(profile, { conversation: sequence }) });
  try {
    const c = conversation(d);
    const pixels = "Only automatic detection of goals from my game screen will work.";
    const blocked = await c.start(pixels);
    assert(blocked.stage === "blocked" && !blocked.error && !blocked.contract &&
      !blocked.result.buildable && !blocked.result.decisions.input,
      "a limitation discards the speculative trigger and incomplete alternative");
    const narrow = await c.start(pixels);
    assert(narrow.stage === "blocked" && !narrow.contract && narrow.result.buildable === alternative,
      "a complete narrower proposal waits for an explicit choice");
    const selected = await c.narrow(narrow);
    assert(selected.stage === "awaiting_contract" && selected.contract.items[0].example.direct && !selected.contract.approvedAt,
      "accepting an alternative does not approve the plan");
    for (const phrase of ["Play my uploaded recording", "Import an AI voice clip"]) {
      const job = await c.start(phrase + " when I press the Goal button. The clip says GOAL!");
      assert(job.result.setup === "clip" && job.contract.items[0].example.effect.kind === "clip",
        "the user's clip still needs setup regardless of the model's binding label");
    }
    const yes = await c.start("Use TTS, not my recording. Press the Goal button to say GOAL!");
    assert(yes.contract.items[0].example.direct, "the explicitly rejected recording cannot cancel the TTS selection");
    const initial = await c.start("Скажите GOAL! по нажатию на Goal button.");
    const ru = await c.feedback(initial, choices[0].label);
    assert(ru.contract.items[0].example.direct && ru.result.decisions.effect.quote === choices[0].label,
      "the native synthesis label is valid evidence, while the app owns the custom-answer row");
  } finally { await d.close(); }
}

async function checkDiscardFailedEdit() {
  const profile = tempDir("goofs-discard-");
  const invalid = { outcome: "approved" };
  const creation = { conversation: [goal.plan, invalid, invalid] };
  let d = await startDesktop({ profile, env: writeScripts(profile, creation) });
  const edit = "Change the phrase to NICE!";
  const warning = "I couldn’t update the plan. Your answer is saved. Try sending it again.";
  try {
    const c = conversation(d);
    const ready = await c.start([goal.description, goal.voice, goal.signal].join(" "));
    const id = ready.id;
    const key = "creation.feedback." + id;
    const has = (view, action) => view.elements.some(e => e.key === "creation-" + action + ":" + id && !e.disabled);
    const open = async () => {
      await d.rpc("ui.start");
      await d.rpc("ui.click", { target: "role:button:Workbench" });
      await waitFor(async () => has(await d.rpc("ui.snapshot"), "approve"), { label: "approve the current plan" });
    };
    await open();
    assert((await d.rpc("ui.snapshot")).texts.includes("Live permission needed: Speak aloud."),
      "approval distinguishes the requested speech action from permission to perform it");
    await d.rpc("ui.click", { target: "key:creation-edit:" + id });
    await d.rpc("ui.setInput", { key, value: edit });
    await d.rpc("ui.click", { target: "key:creation-feedback:" + id });
    const retry = await waitFor(async () => {
      const job = await c.settled(id);
      return job.result?.retryAnswer === edit && job;
    }, { label: "edit failed" });
    const shown = await waitFor(async () => {
      const s = await d.rpc("ui.snapshot");
      return has(s, "feedback") && has(s, "discard") && s;
    }, { label: "retry or discard" });
    await expectRpcError(c.approve(retry), "invalid_state");
    await d.rpc("ui.click", { target: "key:creation-discard:" + id });
    await d.rpc("settings.set", { key: "ui.language", value: "ru" });
    await waitFor(async () => {
      const shown = (await d.rpc("ui.snapshot")).texts;
      return shown.includes("Проверьте план") && shown.includes("Нужно разрешение для эфира: Озвучивать текст.");
    }, {label: "refresh workbench"});
    await d.rpc("settings.set", { key: "ui.language", value: "en" });
    await waitFor(async () => (await d.rpc("ui.snapshot")).texts.includes("Review the plan"), { label: "refresh finished" });
    const current = await c.settled(id);
    assert(!current.result.retryAnswer && !current.error && current.updatedAt > retry.updatedAt,
      "discarding the failed edit clears it on disk as well as in the editor");
    assert(shown.texts.includes(warning) && !has(shown, "approve"), "the failed plan edit explains what the streamer can do");
    assertEqual(current.contract, ready.contract, "discard preserves the exact unapproved plan");
    await expectRpcError(c.approve(retry), "conflict");
    await d.close({ keepProfile: true });
    d = await startDesktop({ profile, env: writeScripts(profile, { conversation: [invalid] }) });
    await open();
    const restarted = await d.rpc("ui.snapshot");
    assert(!has(restarted, "discard") && !restarted.texts.includes(warning), "discard survives a restart");
  } finally { await d.close(); }
}
export default async function run() {
  await checkDiscardFailedEdit();
  await checkLimitAndSetup();
  await checkSpeechCondition();
  await checkEligibility();
  await checkSourceSwap();
  await checkMixedSourceSwitch();
  await checkProvisionalQuestion();
  await checkChangingSource();
  await checkChosenIdea();
  await checkChosenEdit();
  await checkSourceIntent();
  await checkIntentBoundaries();
  await checkEvidence();
  await checkContributionShape();
  await checkBrief();
  await checkLongBrief();
}
