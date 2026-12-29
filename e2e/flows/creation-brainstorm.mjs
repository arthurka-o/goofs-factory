import { startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, expectRpcError, tempDir, waitFor } from "../lib/util.mjs";
import { writeScripts } from "./creation-flow.mjs";

const PROMPT = "give chat something playful to do";
const SHARED = "Each chat message adds one point to a shared counter";
const GUESS = "Viewers guess the next number and the closest guess wins";
const FIRST_REPLY = "Two directions: " + SHARED + ". Or " + GUESS + ". Which one?";
const PICK = "the first one, but can we reward returning chatters somehow?";
const SECOND_REPLY = "Returning chatters could earn double points, or only their messages could count. Which feels fair?";
const DECISION = "Only count returning chatters";
const ALTERNATIVE = "Give returning chatters double points";
const SUMMARY = ["One shared score for returning chatters.", "Track it in your panel."];
const ITEMS = [
  { text: "Each chat message from a returning chatter adds one point to the shared counter.", outward: false },
  { text: "The shared counter stays visible in the streamer panel.", outward: false },
];

export async function caseBrainstormRetry() {
  const profile = tempDir("goofs-e2e-brainstorm-retry-");
  const original = "Only count chatters who joined last week.";
  const edited = "Only count returning chatters, including today.";
  const failure = { error: { tag: "transport_error", message: "Could not interpret this message.", retryable: false } };
  const pitch = { outcome: "brainstorm", reply: SECOND_REPLY, choices: [ALTERNATIVE, DECISION],
    name: "Returning Chat", cardDescription: SUMMARY.join("\n"), viewerOverlay: false };
  let desktop = await startDesktop({ profile, env: writeScripts(profile, {
    interpret: [pitch, { ...failure, expectPrompt: [PROMPT, SECOND_REPLY, original] }],
  }) });
  try {
    const { id: jobId } = await desktop.rpc("creation.start", { description: PROMPT });
    const job = () => desktop.rpc("creation.get", { jobId });
    const startUi = async () => {
      await desktop.rpc("ui.start");
      await desktop.rpc("ui.click", { target: "role:button:Workbench" });
      await waitFor(async () => (await desktop.rpc("ui.snapshot")).texts.includes(SECOND_REPLY),
        { label: "the original question is open" });
    };
    const field = "creation.feedback." + jobId;
    const action = "creation-feedback:" + jobId;
    const send = async value => {
      await desktop.rpc("ui.setInput", { key: field, value });
      await waitFor(async () => {
        const view = await desktop.rpc("ui.snapshot");
        return view.texts.includes("Your answer: " + value) && view.elements.some(e => e.key === action && !e.disabled);
      }, { label: "the editable reply is ready to send" });
      await desktop.rpc("ui.click", { target: "key:" + action });
    };
    const checkRetry = async () => {
      const view = await waitFor(async () => {
        const s = await desktop.rpc("ui.snapshot");
        return s.texts.includes("Your answer: " + original) && s.texts.some(t => t.includes(failure.error.message)) &&
          s.elements.some(e => e.key === action && !e.disabled) && s;
      }, { label: "show the error alongside the editable failed answer" });
      assert(view.texts.includes(SECOND_REPLY) && !view.elements.some(e => e.key === "creation-approve:" + jobId),
        "a failed answer returns to the same question, not approval");
      const { events } = await desktop.rpc("creation.events", { jobId });
      assertEqual(events.filter(e => e.kind === "worker_started" && e.payload.stage === "interpret").length, 2,
        "showing the failed turn does not start another interpretation");
    };
    await startUi();
    const before = await job();
    await send(original);
    const failed = await waitFor(async () => {
      const current = await job();
      return current.error && current;
    }, { label: "the continuation worker reports its failure" });
    assert(failed.stage === "brainstorming" && failed.error.tag === "transport_error" && !failed.contract,
      "a failed continuation stays in the brainstorm instead of starting over");
    assertEqual(failed.result.review, before.result.review, "the failed answer is a draft, not a second user turn");
    assertEqual(failed.result.draftPlan, before.result.draftPlan, "the preview and overlay decision survive");
    await expectRpcError(desktop.rpc("creation.approve", { jobId }), "invalid_state");
    await checkRetry();
    await desktop.close({ keepProfile: true });
    desktop = await startDesktop({ profile, env: writeScripts(profile, {
      interpret: [{ outcome: "contract", items: ITEMS, expectPrompt: [PROMPT, SECOND_REPLY, edited] }, failure],
      acceptance: [failure],
    }) });
    await startUi();
    await checkRetry();
    await desktop.rpc("ui.setInput", { key: field, value: "" });
    await desktop.rpc("settings.set", { key: "ui.language", value: "ru" });
    await waitFor(async () => (await desktop.rpc("ui.snapshot")).texts.includes("Черновик плана"),
      { label: "refresh the failed brainstorm" });
    await desktop.rpc("settings.set", { key: "ui.language", value: "en" });
    await waitFor(async () => (await desktop.rpc("ui.snapshot")).texts.includes("Waiting for your answer"),
      { label: "a refresh keeps the cleared retry draft empty" });
    await send(edited);
    const plan = await waitFor(async () => {
      const current = await job();
      return current.stage === "awaiting_contract" && current;
    }, { label: "the edited retry reaches approval" });
    assertEqual(plan.result.review.map(m => m.text), [PROMPT, SECOND_REPLY, edited], "only the edited resend enters history");
    assert(!plan.error && !plan.result.retryAnswer && !plan.contract.approvedAt, "retry clears the error without auto-approval");

    await desktop.rpc("creation.approve", { jobId });
    await waitFor(async () => (await job()).stage === "failed", { label: "acceptance failure after a brainstorm remains terminal" });
    const first = await desktop.rpc("creation.start", { description: "A separate idea" });
    await waitFor(async () => (await desktop.rpc("creation.get", { jobId: first.id })).stage === "failed",
      { label: "first interpretation failure remains terminal" });
  } finally {
    await desktop.close();
  }
}

async function caseVoiceSource() {
  const profile = tempDir("goofs-e2e-voice-source-");
  const description = "When chat scores, have a guy say goal out loud.";
  const reply = "How should the announcer say “goal”?";
  const choices = ["Use text-to-speech (TTS)", "Play my own recording", "Play an AI voice clip I generate elsewhere and import"];
  const items = [{ text: "When chat scores, play the streamer's recording of a man saying “goal”.", outward: true }];
  const desktop = await startDesktop({ profile, env: writeScripts(profile, {
    interpret: [
      { outcome: "brainstorm", reply, choices, expectPrompt: [description] },
      { outcome: "contract", items, expectPrompt: [reply, choices[1]] },
    ],
  }) });
  try {
    await desktop.rpc("ui.start");
    await desktop.rpc("ui.resize", { width: 681, height: 800 });
    await desktop.rpc("ui.setInput", { key: "dashboard.prompt", value: description });
    const click = target => desktop.rpc("ui.click", { target });
    await click("key:dashboard-build");
    const view = await waitFor(async () => {
      const s = await desktop.rpc("ui.snapshot", { waitMs: 80 });
      return s.texts.includes(reply) && s;
    }, { label: "voice source question" });
    const radios = view.elements.filter(e => e.role === "radio");
    assertEqual(radios.map(r => r.name), [...choices, "Something else"], "three sources and a custom answer");
    const notes = view.elements.filter(e => e.text === "Recommended");
    assert(notes.length === 1 && notes[0].path.startsWith(radios[0].path + "/") &&
      view.elements.some(e => e.name === "Send answer" && e.disabled), "one ranked suggestion leaves the decision open");
    await click("key:" + radios[1].key);
    await click("role:button:Send answer");
    const job = await waitFor(async () => {
      const s = await desktop.rpc("ui.snapshot", { waitMs: 80 });
      return s.texts.includes(items[0].text) && s.creation.find(j => j.stage === "awaiting_contract");
    }, { label: "the recording choice reaches review" });
    const saved = await desktop.rpc("creation.get", { jobId: job.id });
    assert(saved.result.review.at(-1).text === choices[1] && !saved.contract.approvedAt,
      "the answer is saved verbatim, separate from approval");
  } finally {
    await desktop.close();
  }
}

export default async function run() {
  await caseVoiceSource();
  await caseBrainstormRetry();
  const profile = tempDir("goofs-e2e-creation-brainstorm-");
  const env = writeScripts(profile, {
    interpret: [
      { outcome: "brainstorm", reply: FIRST_REPLY },
      { outcome: "brainstorm", reply: SECOND_REPLY, name: "Returning Chat", cardDescription: SUMMARY.join("\n"),
        viewerOverlay: false, choices: [ALTERNATIVE, DECISION], expectPrompt: [SHARED, PICK] },
      { outcome: "contract", name: "Chat Counter", items: ITEMS, expectPrompt: [SHARED, PICK, SECOND_REPLY, ALTERNATIVE, DECISION] },
    ],
  });
  const desktop = await startDesktop({ profile, env });
  try {
    await desktop.rpc("ui.start");
    await desktop.rpc("ui.resize", { width: 1280, height: 800 });
    const snapshot = async () => desktop.rpc("ui.snapshot", { waitMs: 80 });
    const waitUi = (predicate, label, timeout = 30000) =>
      waitFor(async () => {
        const current = await snapshot();
        return predicate(current) ? current : null;
      }, { timeout, interval: 100, label });
    const jobRow = (snap, id) => (snap.creation || []).find((row) => row.id === id);
    const hasText = (snap, part) => (snap.texts || []).some((value) => value.includes(part));
    const hasButton = (snap, name) =>
      (snap.elements || []).some((element) => element.role === "button" && element.name === name);
    const eventKinds = async (id) =>
      (await desktop.rpc("creation.events", { jobId: id })).events.map((event) => event.kind);

    await desktop.rpc("ui.setInput", { key: "dashboard.prompt", value: PROMPT });
    await desktop.rpc("ui.click", { target: "key:dashboard-build" });
    const pitched = await waitUi(
      (snap) =>
        snap.screen === "Workbench" &&
        (snap.creation || []).some((row) => row.mode === "create" && row.stage === "brainstorming"),
      "the brainstorm waits for a reply"
    );
    const jobId = pitched.creation.find((row) => row.mode === "create").id;
    assert(hasText(pitched, "Draft plan"), "the Workbench offers ideas to explore");
    assert(hasText(pitched, SHARED) && hasText(pitched, GUESS), "the pitch names two concrete ideas");
    assert(hasButton(pitched, "Send answer"), "the brainstorm offers a reply action");
    assert(!hasButton(pitched, "Approve & build"), "nothing can be approved before a contract exists");

    const first = await desktop.rpc("creation.get", { jobId });
    assertEqual(first.result.review.map(m => m.text), [PROMPT, FIRST_REPLY], "the job stores the request and both pitches");
    assert(!first.contract, "brainstorming has no contract");
    await expectRpcError(desktop.rpc("creation.approve", { jobId }), "invalid_state");

    const feedbackKey = "creation.feedback." + jobId;
    const element = (s, key) => s.elements.find(e => e.key === key);
    const send = s => element(s, "creation-feedback:" + jobId);
    const click = target => desktop.rpc("ui.click", { target });
    const key = key => desktop.rpc("ui.key", { key });
    const answer = value => desktop.rpc("ui.setInput", { key: feedbackKey, value });
    const sendAnswer = async text => {
      await waitUi(s => s.texts.includes("Your answer: " + text) && send(s)?.disabled === false, "pending answer is ready");
      await click("key:creation-feedback:" + jobId);
    };
    assert(!first.result.draftPlan && hasText(pitched, "Your idea") && hasText(pitched, PROMPT),
      "a legacy pitch uses the real request and keeps unknown overlay visibility open");
    assert(!hasText(pitched, "Viewers won’t see an overlay.") && send(pitched)?.disabled,
      "a free-form question starts empty without guessing an overlay decision");
    await answer(PICK);
    await sendAnswer(PICK);
    const refined = await waitUi(
      s => jobRow(s, jobId)?.stage === "brainstorming" && hasText(s, SECOND_REPLY) && send(s)?.disabled,
      "the second pitch answers the reply"
    );
    assert(hasText(refined, SHARED) && hasText(refined, PICK), "the follow-up keeps the chosen idea");
    const preview = jobRow(refined, jobId).result.draftPlan;
    assertEqual([preview?.name, preview?.summary, preview?.viewerOverlay], ["Returning Chat", SUMMARY, false],
      "the draft is separate from the contract");
    assert(["Returning Chat", ...SUMMARY, "Waiting for your answer", "Viewers won’t see an overlay."].every(t => refined.texts.includes(t)),
      "the question and the interpreter’s preview appear together");
    const radios = refined.elements.filter(e => e.role === "radio");
    assertEqual(radios.map(e => e.name), [ALTERNATIVE, DECISION, "Something else"], "only this question's replies are selectable");
    assert(radios.every(e => e.focusable && !e.disabled), "all answers are keyboard accessible");

    for (const width of [681, 680, 1280]) {
      const current = await desktop.rpc("ui.resize", { width, height: 800 });
      const [x, y, w, h] = element(current, "workbench-question").target;
      const [left, top, size] = element(current, "workbench-plan").target;
      assert(left >= 0 && left + size <= width + 1, "plan stays within the window at " + width);
      assert(width > 680 ? left >= x + w - 1 && top < y + h : top >= y + h && left < x + w,
        "question and plan switch from side by side to stacked at 680px: " + width);
    }

    const original = "Keep the score for one week";
    await answer(original);
    let focused = await snapshot();
    for (let i = 0; i <= refined.controls.length && focused.focusedKey !== radios[0].key; i++) focused = await key("Tab");
    assertEqual(focused.focusedKey, radios[0].key, "Tab reaches the first suggestion");
    await key("Enter");
    await waitUi(s => s.texts.includes("Your answer: " + ALTERNATIVE), "Enter previews a choice without sending it");
    const presetEdit = "Double points on Fridays";
    await answer(presetEdit);
    await click("role:radio:Something else");
    await waitUi(s => s.focusedKey === feedbackKey && s.texts.includes("Your answer: " + original),
      "the custom option restores and focuses the reply written before any selection");
    await answer("");
    await waitUi(s => send(s)?.disabled && s.texts.includes("Waiting for your answer"), "clearing an answer disables Send");
    const custom = "Only on weekends";
    await answer(custom);
    await click("key:" + radios[0].key);
    await waitUi(s => s.texts.includes("Your answer: " + presetEdit), "switching back restores an edited suggestion");
    await click("key:" + radios[2].key);
    await waitUi(s => s.texts.includes("Your answer: " + custom), "selecting a preset preserved the custom answer");

    await desktop.rpc("settings.set", { key: "ui.language", value: "ru" });
    const translated = await waitUi(s => s.texts.includes("Черновик плана") && s.texts.includes("Ваш ответ: " + custom),
      "changing language preserves the pending answer");
    assertEqual(translated.texts.filter(t => t === "Рекомендуем").length, 1, "one localized recommendation survives choosing another option");
    assert(translated.elements.some(e => e.role === "radio" && e.name === "Другой вариант") &&
      hasButton(translated, "Отправить ответ") && !hasButton(translated, "Одобрить и собрать"),
      "Russian choices still require explicit submission");
    const thread = translated.elements.find(e => e.role === "region" && e.name === "Переписка");
    const messages = translated.elements.filter(e => e.path.startsWith(thread.path + "/")).map(e => e.text);
    assert([PROMPT, FIRST_REPLY, PICK, SECOND_REPLY].every(t => messages.includes(t)) &&
      !element(translated, "workbench-conversation"), "all questions and replies are inline in Russian");
    await click("key:workbench-recent");
    const modal = await key("cmd+k");
    assert(!modal.palette && element(modal, "workbench-dialog"), "recent work keeps shortcuts out of the main window");
    await key("Escape");
    await waitUi(s => !element(s, "workbench-dialog") && s.texts.includes("Ваш ответ: " + custom), "Escape keeps unsent work");
    await desktop.rpc("settings.set", { key: "ui.language", value: "en" });
    await waitUi(s => hasButton(s, "Send answer"), "English actions restored");
    await click("key:" + radios[1].key);
    const selecting = await desktop.rpc("creation.get", { jobId });
    assertEqual(selecting.result.review.length, 4, "picking an answer prepares a reply without submitting it");
    assert(!selecting.contract, "an answer never approves a build");
    await sendAnswer(DECISION);
    const review = await waitUi(
      s => jobRow(s, jobId)?.stage === "awaiting_contract" && hasText(s, "Review the plan"),
      "the chosen direction becomes a contract"
    );
    assert(hasButton(review, "Approve & build") && ITEMS.every(item => review.texts.includes(item.text)),
      "the contract replaces the draft and still asks for approval");
    assert(!review.elements.some(e => e.role === "radio") && !hasButton(review, "Send answer") &&
      ![ALTERNATIVE, DECISION, "Every message", "Use a command"].some(label => hasButton(review, label)),
      "finished questions and generic chat triggers stay out of the contract");
    assert(!element(review, feedbackKey) && hasButton(review, "Request changes") &&
      [FIRST_REPLY, PICK, SECOND_REPLY, DECISION].every(text => review.texts.includes(text)), "review keeps every turn and hides the editor");
    await click("key:creation-edit:" + jobId);
    await waitUi(s => s.focusedKey === feedbackKey && !hasButton(s,"Approve & build") && send(s)?.disabled,
      "request changes opens a focused reply above the actions");
    const editing = await answer("Make the total private.");
    assert(hasButton(editing, "Update plan") && !hasButton(editing, "Approve & build"), "an edit blocks approval");
    await click("key:" + feedbackKey);
    await key("cmd+a");
    await key("cmd+x");
    await waitUi(s => !hasButton(s, "Approve & build") && send(s)?.disabled, "cut keeps the editor open for undo without allowing approval");
    await key("cmd+z");
    const draft = await waitUi(s => hasButton(s, "Update plan") && !hasButton(s, "Approve & build"), "native undo blocks approval again");
    assert(hasButton(draft, "Discard edit"), "the pending change can be discarded");
    assert(!draft.pending.includes("creation-approve:" + jobId), "undo leaves approval idle");
    await key("End");
    await key("Enter");
    await waitUi(s => hasButton(s, "Update plan") && !hasButton(s, "Approve & build"),
      "Enter in the multiline editor cannot approve or submit");
    await click("key:workbench-recent");
    await waitUi(s => element(s, "workbench-dialog")?.name === "Recent work" && s.texts.includes("Editing the plan"),
      "recent work identifies a pending edit");
    await click("key:workbench-job:" + jobId);
    await waitUi(s => !element(s, "workbench-dialog") && hasButton(s, "Update plan") && !hasButton(s, "Approve & build"),
      "reopening the job keeps the approval guard");
    await click("role:button:Discard edit");
    await waitUi(s => hasButton(s, "Approve & build") && !hasButton(s, "Update plan"), "discarding the draft restores approval alone");
    await click("role:button:Cancel draft");
    await waitUi(s => s.confirm?.label === "Discard draft", "cancelling a draft requires confirmation");
    await key("Escape");
    await waitUi(s => !s.confirm && hasButton(s, "Approve & build"), "dismissing cancellation keeps the plan");

    const planned = await desktop.rpc("creation.get", { jobId });
    assertEqual(planned.result.review.map(m => m.text), [PROMPT, FIRST_REPLY, PICK, SECOND_REPLY, DECISION],
      "the conversation survives the transition to review");
    assertEqual(planned.contract.items.map(i => i.text), ITEMS.map(i => i.text), "only the selected behaviour reaches review");
    assert(!planned.contract.approvedAt, "the contract is not approved yet");
    assert(!planned.goofId, "no goof is attached before approval");
    const afterContract = await eventKinds(jobId);
    assert(afterContract.includes("contract_ready"), "reaching the contract is logged");
    assert(!afterContract.includes("contract_approved") && !afterContract.includes("build_started"), "reaching a contract does not approve or build it");
  } finally {
    await desktop.close();
  }
}
