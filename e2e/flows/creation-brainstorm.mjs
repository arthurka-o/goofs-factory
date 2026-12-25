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
const ITEMS = [
  { text: "Each chat message from a returning chatter adds one point to the shared counter.", outward: false },
  { text: "The shared counter stays visible in the streamer panel.", outward: false },
];

export default async function run() {
  const profile = tempDir("goofs-e2e-creation-brainstorm-");
  const env = writeScripts(profile, {
    interpret: [
      { outcome: "brainstorm", reply: FIRST_REPLY },
      { outcome: "brainstorm", reply: SECOND_REPLY, choices: [ALTERNATIVE, DECISION], expectPrompt: [SHARED, PICK] },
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
    await desktop.rpc("ui.click", { target: "Send idea" });
    const pitched = await waitUi(
      (snap) =>
        snap.screen === "Workbench" &&
        (snap.creation || []).some((row) => row.mode === "create" && row.stage === "brainstorming"),
      "the brainstorm waits for a reply"
    );
    const jobId = pitched.creation.find((row) => row.mode === "create").id;
    assert(hasText(pitched, "Explore ideas"), "the Workbench offers ideas to explore");
    assert(hasText(pitched, SHARED) && hasText(pitched, GUESS), "the pitch names two concrete ideas");
    assert(hasButton(pitched, "Send reply"), "the brainstorm offers a reply action");
    assert(!hasButton(pitched, "Approve & build"), "nothing can be approved before a contract exists");

    const first = await desktop.rpc("creation.get", { jobId });
    assertEqual(first.result.review.map(m => m.text), [PROMPT, FIRST_REPLY], "the job stores the request and both pitches");
    assert(!first.contract, "brainstorming has no contract");
    await expectRpcError(desktop.rpc("creation.approve", { jobId }), "invalid_state");

    const feedbackKey = "creation.feedback." + jobId;
    await desktop.rpc("ui.setInput", { key: feedbackKey, value: PICK });
    await desktop.rpc("ui.click", { target: "Send reply" });
    const refined = await waitUi(
      (snap) => jobRow(snap, jobId)?.stage === "brainstorming" && hasText(snap, SECOND_REPLY),
      "the second pitch answers the reply"
    );
    assert(hasText(refined, SHARED), "the follow-up keeps the chosen idea");
    assert(hasButton(refined, ALTERNATIVE) && hasButton(refined, DECISION), "answers come from the current question");
    const custom = await desktop.rpc("ui.setInput", { key: feedbackKey, value: "Double points on Fridays" });
    assert(custom.elements.some(e => e.role === "button" && e.name === DECISION && e.disabled),
      "a preset cannot overwrite a custom answer");
    await desktop.rpc("ui.setInput", { key: feedbackKey, value: "" });
    await desktop.rpc("ui.click", { target: "role:button:" + ALTERNATIVE });
    await desktop.rpc("ui.click", { target: "role:button:" + DECISION });
    const selecting = await desktop.rpc("creation.get", { jobId });
    assertEqual(selecting.result.review.length, 4, "picking an answer prepares a reply without submitting it");
    assert(!selecting.contract, "an answer never approves a build");
    await desktop.rpc("ui.click", { target: "Send reply" });
    const review = await waitUi(
      (snap) => jobRow(snap, jobId)?.stage === "awaiting_contract" && hasText(snap, "Check what your goof will do"),
      "the chosen direction becomes a contract"
    );
    assert(hasButton(review, "Approve & build"), "the contract still asks for approval");
    assert(![ALTERNATIVE, DECISION, "Every message", "Use a command"].some(label => hasButton(review, label)),
      "finished questions and generic chat triggers stay out of the contract");
    const draft = await desktop.rpc("ui.setInput", { key: feedbackKey, value: "Make the total private." });
    assert(hasButton(draft, "Update goof") && !hasButton(draft, "Approve & build"), "an edit blocks approval");
    await desktop.rpc("ui.setInput", { key: feedbackKey, value: "" });
    await waitUi(s => hasButton(s, "Approve & build") && !hasButton(s, "Update goof"), "discarding the draft restores approval alone");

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
