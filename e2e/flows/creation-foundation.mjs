import { startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, expectRpcError, tempDir } from "../lib/util.mjs";

const ACCEPTANCE = `export const scenarios = [
  { id: "item-1", steps: [{ event: { type: "chat", message: { author: "alice", body: "hello" } }, expect: [{ path: "count", equals: 1 }] }] },
  { id: "item-2", steps: [{ event: { type: "chat", message: { author: "alice", body: "hello" } }, expect: [{ path: "count", equals: 1 }] }] },
  { id: "item-3", steps: [{ event: { type: "chat", message: { author: "alice", body: "hello" } }, expect: [{ path: "count", equals: 1 }] }] },
];
`;

export default async function run() {
  const profile = tempDir("goofs-e2e-creation-");
  let desktop = await startDesktop({ profile });
  try {
    const started = await desktop.rpc("creation.start", {
      description: "Read every chat message aloud",
      platforms: ["twitch", "twitch"],
    });
    assert(started.stage === "interpreting" && started.contractRevision === 0, "a new creation job starts interpreting");
    assertEqual(started.platforms, ["twitch"], "platforms are normalized and deduplicated");
    const createdEvents = await desktop.rpc("creation.events", { jobId: started.id });
    assertEqual(createdEvents.events.map((event) => event.kind), ["job_created"], "starting a job appends its first event");

    const interpreted = await desktop.rpc("creation.applyInterpret", {
      jobId: started.id,
      answer: {
        outcome: "contract",
        reason: "",
        items: [
          { text: " When a viewer chats, their message is read aloud. ", outward: false },
          { text: "When a viewer chats, their message is read aloud.", outward: true },
          { text: "The goof posts a notice in the streamer's chat.", outward: true },
        ],
      },
    });
    assert(interpreted.stage === "awaiting_contract" && interpreted.contract.revision === 1, "interpret moves the job to contract approval");
    assertEqual(interpreted.contract.items.map((item) => item.id), ["item-1", "item-2"], "the server assigns item ids and drops duplicate sentences");
    assertEqual(interpreted.contract.items[0].text, "When a viewer chats, their message is read aloud.", "item text is trimmed");
    assert(interpreted.contract.items[1].outward === true, "the outward mark survives interpretation");
    assert(interpreted.contract.viewerOverlay === false, "audio alone defaults to no viewer graphics");

    const edited = await desktop.rpc("creation.edit", {
      jobId: started.id,
      items: [
        { id: "item-1", text: "When a viewer chats, their message is read aloud.", outward: false },
        { id: "item-2", text: "The goof posts a starting notice in the streamer's chat.", outward: true },
        { text: "After a restart, the goof keeps its saved state.", outward: false },
      ],
    });
    assert(edited.contract.revision === 2, "an edit bumps the contract revision");
    assertEqual(edited.changedIds, ["item-2"], "only the changed sentence is reported");
    assertEqual(edited.addedIds, ["item-3"], "an added sentence gets a fresh id");
    assertEqual(edited.removedIds, [], "no sentence was removed");
    assertEqual(edited.contract.items.map((item) => item.id), ["item-1", "item-2", "item-3"], "active items keep their order");

    const unchanged = await desktop.rpc("creation.edit", {
      jobId: started.id,
      items: edited.contract.items.filter((item) => item.status === "active").map((item) => ({
        id: item.id,
        text: item.text,
        outward: item.outward,
      })),
    });
    assert(unchanged.contract.revision === 2 && unchanged.changedIds.length === 0 && unchanged.addedIds.length === 0, "unchanged edits do not bump the revision");

    const approved = await desktop.rpc("creation.approve", { jobId: started.id });
    assert(approved.stage === "accepting" && approved.contract.approvedAt > 0, "approval freezes the contract and starts acceptance");

    const missing = await expectRpcError(
      desktop.rpc("creation.freezeAcceptance", {
        jobId: started.id,
        source: 'export const scenarios = [{ id: "item-1", title: "one" }];',
      }),
      "invalid_acceptance"
    );
    assert(missing.code === "invalid_acceptance", "acceptance without every active item is refused");

    for (const event of [{type: "tick"}, {type: "timer", id: "deadline"}, {type: "scene"}, {type: "custom", name: "countdown.finished"}, {type: "custom", name: "obs.fakeTimer"}, {type: "custom", name: "twitch.fakeReward"}]) {
      const source = ACCEPTANCE.replace('{ type: "chat", message: { author: "alice", body: "hello" } }', JSON.stringify(event));
      const error = await expectRpcError(desktop.rpc("creation.freezeAcceptance", {jobId: started.id, source}), "invalid_acceptance");
      assert(error.message.includes("live runtime"), "simulator-only " + event.type + " cannot be frozen");
    }
    const invalidControl = ACCEPTANCE.replace('{ type: "chat", message: { author: "alice", body: "hello" } }',
      '{ type: "control", id: "setGamePhrase", value: "test" }');
    const invalid = await expectRpcError(desktop.rpc("creation.freezeAcceptance", {jobId: started.id, source: invalidControl}), "invalid_acceptance");
    assert(invalid.message.includes("control id"), "a control ID the harness cannot declare is rejected before building");
    const frozen = await desktop.rpc("creation.freezeAcceptance", { jobId: started.id, source: ACCEPTANCE });
    assert(frozen.contract.acceptanceDigest && frozen.contract.acceptanceSource === ACCEPTANCE, "acceptance source and digest are frozen on the contract");
    assert(frozen.contract.items.every((item) => item.scenarioId === item.id), "each active item is linked to its scenario");

    await expectRpcError(
      desktop.rpc("creation.edit", { jobId: started.id, items: [] }),
      "invalid_state"
    );

    const idea = await desktop.rpc("creation.start", { description: "Give me some ideas" });
    const pitch = (reply, items = [], choices = []) => desktop.rpc("creation.applyInterpret", {
      jobId: idea.id, answer: { outcome: "brainstorm", reply, items, choices },
    });
    await expectRpcError(pitch(" "), "invalid_interpret");
    await expectRpcError(pitch("x".repeat(1001)), "invalid_interpret");
    await expectRpcError(pitch("Pick one", [{ text: "Send a message." }]), "invalid_interpret");
    const ideas = await pitch("Should chat play a game or help manage questions?", [],
      [" Game ", "Game", "Manage questions", "x".repeat(81)]);
    assertEqual(ideas.result.review.at(-1).choices, ["Game", "Manage questions"], "answer labels are short and distinct");
    assert(ideas.stage === "brainstorming" && !ideas.contract, "a pitch grants no behaviour");
    const choice = "The second one, a private question queue.";
    let conversation = ideas;
    for (let turn = 1; turn <= 14; turn++) {
      await desktop.rpc("creation.feedback", { jobId: idea.id, message: turn === 1 ? choice : "Variation " + turn });
      conversation = await pitch("Option " + turn, [], [null, { label: "ignored" }, "One option"]);
      assert(!conversation.result.review.at(-1).choices, "an unusable choice list falls back to a written reply");
    }
    const history = conversation.result.review.map(m => m.text);
    assertEqual(history.length, 30, "the transcript keeps turns outside the model context");
    assert(history.includes("Variation 2") && history.includes("Option 2"), "earlier exchanges survive later questions");
    assertEqual(history.slice(1, 4), [ideas.result.review[1].text, choice, "Option 1"], "the initial choice stays with its pitches");
    assertEqual(history.slice(-2), ["Variation 14", "Option 14"], "the latest exchange follows the earlier decisions");
    await desktop.rpc("creation.cancel", { jobId: idea.id });
    await expectRpcError(desktop.rpc("creation.feedback", { jobId: idea.id, message: "game" }), "invalid_state");

    const narrowJob = await desktop.rpc("creation.start", { description: "Record my screen" });
    const narrowed = await desktop.rpc("creation.applyInterpret", {
      jobId: narrowJob.id,
      answer: {
        outcome: "narrow",
        reason: "The stream picture cannot be recorded",
        dropped: "Record my screen",
        buildable: "Show a recording indicator on the overlay",
        items: [],
      },
    });
    assert(narrowed.stage === "blocked" && narrowed.result.outcome === "narrow", "a partial request parks as a narrower proposal");
    const chosen = await desktop.rpc("creation.narrow", { jobId: narrowJob.id });
    assert(chosen.stage === "interpreting" && chosen.description === "Show a recording indicator on the overlay", "choosing the narrower proposal updates the description and re-enters interpret");
    assertEqual(chosen.result.review.map(m => m.text), [narrowJob.description, narrowed.result.reason + "\n" + narrowed.result.buildable, chosen.description],
      "the first request and the narrower alternative remain in order");
    await desktop.rpc("creation.cancel", { jobId: narrowJob.id });

    const blockedJob = await desktop.rpc("creation.start", { description: "Do something disallowed" });
    const blocked = await desktop.rpc("creation.applyInterpret", {
      jobId: blockedJob.id,
      answer: { outcome: "blocked", reason: "Not allowed", items: [] },
    });
    assert(blocked.stage === "blocked" && blocked.result.outcome === "blocked" && !blocked.result.missing, "a blocked request records its reason");
    const cancelled = await desktop.rpc("creation.cancel", { jobId: blockedJob.id });
    assert(cancelled.stage === "cancelled", "a non-terminal job can be cancelled");
    await expectRpcError(desktop.rpc("creation.cancel", { jobId: blockedJob.id }), "conflict");

    const restartJob = await desktop.rpc("creation.start", { description: "Persist across restart" });
    await desktop.close({ keepProfile: true });
    desktop = await startDesktop({ profile });

    const interrupted = await desktop.rpc("creation.get", { jobId: restartJob.id });
    assert(interrupted.stage === "interrupted", "an active job is marked interrupted after a restart");
    const resumed = await desktop.rpc("creation.resume", { jobId: restartJob.id });
    assertEqual([resumed.stage, resumed.result], [restartJob.stage, restartJob.result], "resuming restores the saved stage and draft metadata");
    const restored = await desktop.rpc("creation.get", { jobId: started.id });
    assert(restored.stage === "interrupted" && restored.contract.acceptanceDigest, "a contract and frozen acceptance survive a restart");
    assert(restored.contract.viewerOverlay === false, "the approved viewer setting survives edits and restart");

    const listed = await desktop.rpc("creation.list");
    assertEqual(listed.jobs.length, 5, "every creation job is listed after restart");
    const events = await desktop.rpc("creation.events", { jobId: started.id });
    assert(
      ["job_created", "contract_ready", "contract_edited", "contract_approved", "acceptance_frozen"].every((kind) =>
        events.events.some((event) => event.kind === kind)
      ),
      "the job event log records each lifecycle step"
    );
  } finally {
    if (desktop) await desktop.close();
  }
}
