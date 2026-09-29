import type { GenerationTimelineView } from "@goofs/types";

/**
 * Hand-coded fixtures that match what `generation_events` will produce when the v2 runtime
 * emits per-step tool rows. Used by:
 *   - the History section's first paint (no real runs yet in the user's view)
 *   - the live Make-a-goof view, while we are still mocking
 *
 * Once the runtime exposes events through the GET endpoint, the live view reads from there;
 * these stay as fixtures for the History section's empty state and for visual review.
 */

// The fullscreen-image case from the real 75041e30-… run on 2026-09-28. Reconstructed from
// the `generation_events` rows for that run, with realistic timings and reasoning snippets.
// Status: paused on round 2, budget exhausted.
export const mockPausedTimeline: GenerationTimelineView = {
  jobId: "75041e30-5a2c-45f9-a17a-b2ca99394dc0",
  description:
    "I press a button and picture appears on my stream fullscreen for 5 seconds, then fades away",
  status: "paused",
  preface: {
    triage: {
      verdict: "build",
      reason: "An image control plus an overlay flash is buildable.",
      durationMs: 1840,
    },
    drafting: { scenarios: 5, durationMs: 6420 },
  },
  rounds: [
    {
      index: 1,
      phase: "drafting-bundle",
      title: "Wrote the bundle",
      steps: [
        {
          // A single batch read at the start of the round — the model knew what it
          // needed from the SDK index, so it asked for all four names in one tool call.
          // The dashboard renders this as one row with a "show names" toggle. The
          // reasoning preview sits inline so the streamer sees the model's intent
          // without expanding the full reasoning.
          kind: "lookup",
          what: "4 names",
          durationMs: 31,
          ok: true,
          t: 3936,
          reasoningPreview:
            "Reading everything I'll need to know up front — the chat handler, the control shape, and the overlay root.",
          reasoningFull:
            "I should read the chat handler, the control descriptor, the overlay root, and the state type all at once. The state type is probably what I need to extend with my `imageUrl` field. The controls tell me what shape to use for the image picker; Stage tells me where it renders.",
          batchItems: [
            { kind: "lookup", what: "chat.onMessage", durationMs: 11, ok: true, t: 1104 },
            { kind: "lookup", what: "ControlDescriptor", durationMs: 8, ok: true, t: 2200 },
            { kind: "lookup", what: "Stage", durationMs: 7, ok: true, t: 2900 },
            {
              kind: "lookup",
              what: "State",
              durationMs: 5,
              ok: false,
              error: "lookup: no SDK member, type, or overlay component named 'State'",
              t: 3800,
            },
          ],
        },
        {
          // A follow-up single read after the model noticed it needed `state.publish`.
          kind: "lookup",
          what: "state.publish",
          durationMs: 12,
          ok: true,
          t: 12000,
          reasoningPreview:
            "Now I need to see how state publishing works before I write logic.ts.",
          reasoningFull:
            "I need to check state.publish — the failure said the test expects `showing` to flip back to false, so I need to know whether publishing the right key clears it, or whether the trigger needs to clear it.",
        },
        {
          kind: "submit_answer",
          what: "5 files · Image flash",
          durationMs: 0,
          ok: true,
          t: 28455,
        },
      ],
      problems: [],
      terminated: "answered",
      durationMs: 28455,
      inputTokens: 85359,
      outputTokens: 7449,
    },
    {
      index: 1,
      phase: "checking",
      title: "Checked it",
      steps: [],
      problems: [],
      terminated: "answered",
      durationMs: 240,
      inputTokens: 0,
      outputTokens: 0,
    },
    {
      index: 1,
      phase: "testing",
      title: "Ran the tests",
      steps: [],
      problems: [
        'When you press the trigger button, the chosen image fills the overlay fullscreen, holds for 5 seconds, then fades out.: the image has faded off the overlay / actual: true / expected: false',
        'After the stream restarts, the chosen image is still loaded and the button still works.: the hold has elapsed / actual: true / expected: false',
      ],
      terminated: "answered",
      durationMs: 14820,
      inputTokens: 0,
      outputTokens: 0,
    },
    {
      index: 2,
      phase: "fixing-bundle",
      title: "Fixed it (round 2 of 3)",
      steps: [
        {
          kind: "lookup",
          what: "state.publish",
          reasoningPreview:
            "I should look up how publishing state works so I can decide where the trigger should fire it from.",
          reasoningFull:
            "I should look up how publishing state works so I can decide where the trigger should fire it from. The test failed because it expected the image to still be showing when the hold hasn't elapsed yet — I need to think about whether the trigger clears on a timer or whether the test runner is advancing time.",
          durationMs: 1,
          ok: true,
          t: 82158,
        },
        {
          kind: "submit_answer",
          what: "5 files · Fullscreen image on trigger",
          durationMs: 0,
          ok: true,
          t: 91887,
        },
        {
          kind: "submit_answer",
          what: "5 files · Fullscreen image on trigger",
          durationMs: 0,
          ok: true,
          t: 131851,
        },
        {
          kind: "submit_answer",
          what: "5 files · Fullscreen image on trigger",
          durationMs: 0,
          ok: true,
          t: 140079,
        },
      ],
      problems: [],
      terminated: "budget-exhausted",
      durationMs: 140079,
      inputTokens: 92340,
      outputTokens: 8412,
    },
  ],
  totalDurationMs: 218_194,
  totalInputTokens: 187_699,
  totalOutputTokens: 17_861,
  pauseReason: "budget-exhausted",
  pauseMessage:
    "The model looked at the failing test and submitted the same bundle three more times without changing the approach. Continuing would spend another round on the same shape of answer.",
};

// A clean run that converged on round 1. Used to show the success state in the History list.
export const mockDoneTimeline: GenerationTimelineView = {
  jobId: "f37c004e-7594-40a2-9078-63ec34b09300",
  description:
    "Every 10 messages in chat one is picked randomly and played on stream",
  status: "done",
  preface: {
    triage: { verdict: "build", durationMs: 1610 },
    drafting: { scenarios: 4, durationMs: 5200 },
  },
  // Present on a finished run too: what this goof was approved to do, read-only, under the
  // rounds. It is the thing you want when you open an old run and cannot remember.
  draft: {
    rows: [
      { text: "Every tenth message in chat puts one viewer in the running pool", outward: false, edited: false },
      { text: "A viewer is picked from that pool at random and shown on the overlay", outward: false, edited: false },
      { text: "The pick is announced in my channel so chat can react to it", outward: true, edited: true },
      { text: "The pool empties back to nothing once the pick is made", outward: false, edited: false },
    ],
    problems: [],
  },
  rounds: [
    {
      index: 1,
      phase: "drafting-bundle",
      title: "Wrote the bundle",
      steps: [
        { kind: "lookup", what: "Pool", durationMs: 180, ok: true, t: 2100 },        { kind: "lookup", what: "pool.create", durationMs: 220, ok: true, t: 4400 },
        { kind: "lookup", what: "chat.onMessage", durationMs: 180, ok: true, t: 6800 },
        {
          kind: "lookup",
          what: "SpeakingAvatar",
          durationMs: 90,
          ok: true,
          t: 9100,
        },
        { kind: "submit_answer", what: "5 files · Chat Pick", durationMs: 0, ok: true, t: 14200 },
      ],
      problems: [],
      terminated: "answered",
      durationMs: 14200,
      inputTokens: 16240,
      outputTokens: 9120,
    },
    {
      index: 1,
      phase: "checking",
      title: "Checked it",
      steps: [],
      problems: [],
      terminated: "answered",
      durationMs: 180,
      inputTokens: 0,
      outputTokens: 0,
    },
    {
      index: 1,
      phase: "testing",
      title: "Ran the tests",
      steps: [],
      problems: [],
      terminated: "answered",
      durationMs: 6440,
      inputTokens: 0,
      outputTokens: 0,
    },
  ],
  totalDurationMs: 37_440,
  totalInputTokens: 26_240,
  totalOutputTokens: 9_920,
  result: {
    definitionId: "def-chatpick-001",
    instanceId: "inst-chatpick-001",
    name: "Chat Pick",
  },
};

/**
 * Mid-triage, before anything has finished. This is the state the log was getting wrong: the
 * preface only holds *finished* phases, so without `activePhase` this rendered as an empty
 * body under a header — or, with the in-flight round ungated, as a lone "Writing the bundle"
 * for a minute before three finished rows landed above it at once.
 */
export const mockTriagingTimeline: GenerationTimelineView = {
  jobId: "75041e30-5a2c-45f9-a17a-b2ca99394dc0",
  description:
    "I press a button and picture appears on my stream fullscreen for 5 seconds, then fades away. it also plays a soundclip when i press a button",
  status: "running",
  activePhase: "triaging",
  preface: {},
  rounds: [],
  totalDurationMs: 1400,
  totalInputTokens: 2_180,
  totalOutputTokens: 0,
};

/**
 * Drafting in progress: triage has landed, drafting is spinning.
 */
export const mockDraftingTimeline: GenerationTimelineView = {
  jobId: "75041e30-5a2c-45f9-a17a-b2ca99394dc0",
  description:
    "I press a button and picture appears on my stream fullscreen for 5 seconds, then fades away. it also plays a soundclip when i press a button",
  status: "running",
  activePhase: "drafting",
  preface: {
    triage: {
      verdict: "build",
      reason: "An image control and an audio control, both overlay primitives.",
      durationMs: 1840,
    },
  },
  rounds: [],
  totalDurationMs: 5100,
  totalInputTokens: 7_400,
  totalOutputTokens: 1_920,
};

/**
 * The state right after approving an **edited** draft, during the second triage pass.
 *
 * This is the bug this fixture exists for. `approvePhase` re-enters `"triaging"` after a
 * streamer changes a sentence — the same phase name the first triage used — so a log that
 * read the phase name instead of the results put a spinner on triage and greyed "Worked out
 * what it would do" back out to a placeholder, on the step the streamer had just confirmed.
 *
 * Both rows carry results here, which is what makes it the deciding case: the results say
 * both phases finished, and only the phase name says otherwise.
 */
export const mockApprovingTimeline: GenerationTimelineView = {
  jobId: "75041e30-5a2c-45f9-a17a-b2ca99394dc0",
  description:
    "I press a button and picture appears on my stream fullscreen for 5 seconds, then fades away. it also plays a soundclip when i press a button",
  status: "running",
  activePhase: "triaging",
  preface: {
    triage: {
      verdict: "build",
      reason: "An image control and an audio control, both overlay primitives.",
      durationMs: 1840,
    },
    drafting: { scenarios: 6, durationMs: 6420 },
  },
  rounds: [],
  totalDurationMs: 11_400,
  totalInputTokens: 18_900,
  totalOutputTokens: 5_100,
};

/**
 * Round 2 in progress, after round 1 failed.
 *
 * This is the gap the timeline had. The in-flight row was gated on `rounds.length === 0`, so
 * the moment round 1 landed in `rounds` it disappeared — and round 2 had no representation at
 * all until round 2 finished. The header said "Round 2 of 3" above a list that stopped at
 * round 1, and there was no way to tell a working run from a stalled one.
 *
 * The rows below are the real tool calls from run 14ba7d30's round 2: three lookups, then the
 * answer, then a second batch and the answer that passed.
 */
export const mockFixingTimeline: GenerationTimelineView = {
  jobId: "14ba7d30-2c75-42f4-84c9-ece58fbf7e94",
  description:
    "I press a button and picture appears on my stream fullscreen for 5 seconds, then fades away. it also plays a soundclip when i press a button",
  status: "running",
  activePhase: "fixing",
  activeRound: 2,
  activeSteps: [
    { kind: "lookup", what: "goof.controls.value", durationMs: 4, ok: true, t: 2966 },
    { kind: "lookup", what: "goof.controls.declare", durationMs: 1, ok: true, t: 2970 },
    { kind: "lookup", what: "ControlDescriptor", durationMs: 4, ok: true, t: 9860 },
    { kind: "lookup", what: "ControlValue", durationMs: 3, ok: true, t: 9863 },
    { kind: "lookup", what: "goof.state.publish", durationMs: 1, ok: true, t: 9864 },
  ],
  preface: {
    triage: {
      verdict: "build",
      reason: "An image control and an audio control, both overlay primitives.",
      durationMs: 1840,
    },
    drafting: { scenarios: 6, durationMs: 6420 },
  },
  rounds: [
    {
      index: 1,
      phase: "drafting-bundle",
      title: "Wrote the bundle",
      steps: [
        { kind: "lookup", what: "GoofTestCase", durationMs: 180, ok: true, t: 7424 },
        { kind: "lookup", what: "ImageControl", durationMs: 180, ok: true, t: 7425 },
        { kind: "lookup", what: "AudioControl", durationMs: 5, ok: true, t: 7428 },
        { kind: "submit_answer", what: "1 files", durationMs: 0, ok: true, t: 20362 },
        { kind: "submit_answer", what: "7 files", durationMs: 0, ok: true, t: 30794 },
      ],
      problems: [
        "logic.test.ts: The selected image and soundclip stay selected across stream restarts.: the image control's value persists — actual: undefined, expected: /api/assets/persistent.png",
      ],
      // Not `answered`. This round failed, and round 2 is what fixed it.
      terminated: "repaired",
      durationMs: 32400,
      inputTokens: 113_758,
      outputTokens: 2612,
    },
  ],
  totalDurationMs: 67_400,
  totalInputTokens: 202_764,
  totalOutputTokens: 5962,
};

/**
 * The review step, paused before anything is built.
 *
 * The same fullscreen-image case the other fixtures use, because it is the one description we
 * have seen a real model draft against — and because it is a two-sentence ask ("show a picture
 * for 5 seconds" and "also play a sound") that comes back as five, which is exactly the
 * expansion a streamer has to check.
 *
 * Three things are deliberately present so the visual can be judged on them rather than on an
 * empty state: one parked sentence triage would not accept, one that acts outward, and one
 * the streamer has already rewritten. The rest are ordinary.
 */
export const mockScenariosTimeline: GenerationTimelineView = {
  jobId: "75041e30-5a2c-45f9-a17a-b2ca99394dc0",
  description:
    "I press a button and picture appears on my stream fullscreen for 5 seconds, then fades away. it also plays a soundclip when i press a button",
  status: "scenarios",
  preface: {
    triage: {
      verdict: "build",
      reason: "An image control and an audio control, both overlay primitives.",
      durationMs: 1840,
    },
    drafting: { scenarios: 5, durationMs: 6420 },
  },
  rounds: [],
  draft: {
    rows: [
      {
        text: "Pressing the show button puts the picture I picked on the overlay, fullscreen",
        outward: false,
        edited: false,
      },
      {
        text: "The picture fades away five seconds after it appears",
        outward: false,
        edited: false,
      },
      {
        text: "Pressing the show button also plays the soundclip assigned to it",
        outward: false,
        edited: false,
      },
      {
        // The one the streamer rewrote. Shows the edited marker without needing a click.
        text: "Clicking a viewer in chat picks their avatar as the picture to show",
        outward: true,
        edited: true,
      },
      {
        text: "The picture scales itself to match whatever resolution my stream is running at",
        outward: false,
        edited: false,
      },
    ],
    problems: [
      {
        index: 4,
        reason: "We cannot read your stream's resolution, so the goof has nothing to scale to.",
        missing: "no way to observe the overlay's output size",
      },
    ],
  },
  totalDurationMs: 8260,
  totalInputTokens: 11_240,
  totalOutputTokens: 3_180,
};

// A run that failed after exhausting rounds. Used to show the failure state.
export const mockFailedTimeline: GenerationTimelineView = {  jobId: "c2b1a908-1234-5678-9abc-def012345678",
  description: "Show a slideshow of recent subs with their messages",
  status: "failed",
  preface: {
    triage: { verdict: "build", durationMs: 1480 },
    drafting: { scenarios: 6, durationMs: 7100 },
  },
  rounds: [
    {
      index: 1,
      phase: "drafting-bundle",
      title: "Wrote the bundle",
      steps: [],
      problems: ["logic.ts:12: Type 'Subscriber[]' is not assignable to 'Pool<T>'"],
      terminated: "repaired",
      durationMs: 12100,
      inputTokens: 18240,
      outputTokens: 8420,
    },
    {
      index: 2,
      phase: "fixing-bundle",
      title: "Fixed it (round 2 of 3)",
      steps: [],
      problems: ["logic.ts:34: Property 'pickRecent' does not exist on type 'Pool<T>'"],
      terminated: "repaired",
      durationMs: 14800,
      inputTokens: 19420,
      outputTokens: 8120,
    },
    {
      index: 3,
      phase: "fixing-bundle",
      title: "Fixed it (round 3 of 3)",
      steps: [],
      problems: ["logic.ts:41: Cannot find name 'SubscriberEvent'"],
      terminated: "stuck",
      durationMs: 16200,
      inputTokens: 21120,
      outputTokens: 9240,
    },
  ],
  totalDurationMs: 62_020,
  totalInputTokens: 58_780,
  totalOutputTokens: 25_780,
  failure: {
    error:
      "The model could not get this one right, even after correcting itself three times.",
    problems: [
      "logic.ts:41: Cannot find name 'SubscriberEvent'",
    ],
    failingScenarios: [
      "When a viewer subscribes, their name and message appear on the overlay for 8 seconds",
      "Up to five recent subs are kept in the list at any time",
    ],
  },
};
