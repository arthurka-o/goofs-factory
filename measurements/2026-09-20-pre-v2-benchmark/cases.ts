/**
 * The v1 codegen benchmark battery. Run before and after the v2 agent-loop refactor
 * (`docs/The Generation Prompt.md`) against the same vendor; pass criterion is v2 ≥ v1
 * on every tier.
 *
 * Two tiers, two purposes:
 *
 * - **Tier A** (8 cases) is the **prompt-iteration battery**. Small enough to run after
 *   each prompt edit (~3 min, ~$0.50 cold against MiniMax-M3 / DeepSeek-pro). Enough
 *   coverage to catch a regression on the in-scope archetypes
 *   ([Beta.md Phase 0](../../docs/Beta.md) § "The gate"), but not enough to defend the
 *   "70% within one revision" number — that's Tier B's job.
 * - **Tier B** (25 cases) is the **gate-for-shipping battery**. The full Phase 0 set from
 *   `Beta.md`. Run once on the v1 baseline before the refactor lands, once on v2 after it
 *   converges. ~10 min wall, ~$2 cold. The 70% rule in `Beta.md` is the decision rule
 *   that decides whether v2 ships to streamers.
 *
 * What the runner scores mechanically: did the run converge, on how many rounds, how
 * much input/output/cache was billed. The "ships after one revision / ships as-is /
 * needs hand-holding / can't build" rubric in `Beta.md` is human scoring — the runner
 * prints the bundle and lets the scorer decide.
 *
 * Source-of-truth for the descriptions: `docs/Beta.md` Phase 0 in-scope archetypes
 * (chat-as-single-agent, chat-as-individuals, message rewriting, chat-driven counters /
 * leaderboards, spotlight variants, soundboard). The worked example
 * (`goofs/spotlight`) is in Tier A so the model's behaviour on it is comparable to
 * every other tier-A case; `bingo` is deliberately excluded so a regeneration of bingo
 * proves something.
 */

export interface Case {
  /** Short slug used as the run directory name and the log file basename. */
  slug: string;
  /** The user-facing description, exactly as it would be typed into the create box. */
  description: string;
  /** Tier A or Tier B. */
  tier: "A" | "B";
  /**
   * What shape this case probes. The reason for the tier-A pick: every archetype in
   * `Beta.md` Phase 0 in-scope, plus one soundboard (audio-control kind) and one
   * leaderboard (counter pattern).
   */
  archetype:
    | "chat-as-single-agent"
    | "chat-as-individuals"
    | "message-rewriting"
    | "chat-driven-counter"
    | "spotlight"
    | "soundboard";
}

/**
 * Tier A — the iteration battery. One case per archetype in `Beta.md` Phase 0 in-scope,
 * plus the worked example (so the model's behaviour on `goofs/spotlight` is comparable
 * to the rest of Tier A) and one soundboard case (because the audio-control kind
 * landed mid-cycle and is the case most likely to regress silently).
 */
export const TIER_A: Case[] = [
  {
    slug: "spotlight-worked-example",
    description: "A randomly chosen viewer gets their name on stream and their messages spoken.",
    tier: "A",
    archetype: "spotlight",
  },
  {
    slug: "chat-as-single-agent",
    description:
      "Every 10 messages in chat one is picked randomly and played on stream.",
    tier: "A",
    archetype: "chat-as-single-agent",
  },
  {
    slug: "chat-as-individuals",
    description:
      "Viewers type !fight to join a brawl, I press a button to run a round, and the AI narrates" +
      " who won in the voice of a boxing announcer.",
    tier: "A",
    archetype: "chat-as-individuals",
  },
  {
    slug: "message-rewriting",
    description:
      "Read chat out loud but in the voice of a pirate — every chat message gets the pirate" +
      " treatment and the overlay shows the original next to the rewritten.",
    tier: "A",
    archetype: "message-rewriting",
  },
  {
    slug: "chat-driven-counter",
    description:
      "Show how many times the streamer has died in the game today on the overlay, with a" +
      " button to add one and chat typing !die to add one.",
    tier: "A",
    archetype: "chat-driven-counter",
  },
  {
    slug: "soundboard",
    description:
      "A soundboard: twelve pads I load my own sound clips onto and play from the panel.",
    tier: "A",
    archetype: "soundboard",
  },
  {
    slug: "roast-the-streamer",
    description:
      "Chat votes on how badly I'm playing and the overlay roasts me for it.",
    tier: "A",
    archetype: "chat-as-single-agent",
  },
  {
    slug: "vague-but-buildable",
    description: "Something chaotic with my chat. I'll know it when I see it.",
    tier: "A",
    archetype: "spotlight",
  },
];

/**
 * Tier B — the gate battery. The 25-case Phase 0 set from `Beta.md`, expanded from
 * the 8 in Tier A. Same archetypes; more variety per archetype so a model that
 * happens to nail the Tier A shape does not pass the gate by accident.
 *
 * Descriptions are paraphrased from the in-scope archetypes, not transcribed from
 * specific streamers — the gate is "is this buildable?", not "did this work
 * somewhere?". `Beta.md` is the source of truth for the rubric; this file is the
 * source of truth for the cases.
 */
export const TIER_B: Case[] = [
  ...TIER_A,

  // Chat-as-single-agent — additional shapes
  {
    slug: "single-agent-compliment",
    description:
      "Every 30 seconds, pick a random chatter and read their last message out loud with" +
      " a compliment added.",
    tier: "B",
    archetype: "chat-as-single-agent",
  },
  {
    slug: "single-agent-shoutout-sub",
    description:
      "When someone subscribes, shout them out on the overlay and read their last chat" +
      " message.",
    tier: "B",
    archetype: "chat-as-single-agent",
  },
  {
    slug: "single-agent-emote-spell",
    description:
      "Build up a spell on the overlay: chat types a sequence of emotes and when the" +
      " spell is complete, a sound plays and the overlay flashes.",
    tier: "B",
    archetype: "chat-as-single-agent",
  },

  // Chat-as-individuals — additional shapes
  {
    slug: "individuals-trivia",
    description:
      "Five viewers race to answer a trivia question; first to type the right answer" +
      " wins a point on a leaderboard.",
    tier: "B",
    archetype: "chat-as-individuals",
  },
  {
    slug: "individuals-vote-kick",
    description:
      "Viewers vote on which of three stream segments happens next; the winning option" +
      " runs.",
    tier: "B",
    archetype: "chat-as-individuals",
  },

  // Message rewriting — additional shapes
  {
    slug: "rewrite-yoda",
    description: "Read chat aloud but in Yoda-speak.",
    tier: "B",
    archetype: "message-rewriting",
  },
  {
    slug: "rewrite-translate-french",
    description:
      "Read chat out loud in French — every message gets translated before the TTS" +
      " plays.",
    tier: "B",
    archetype: "message-rewriting",
  },

  // Chat-driven counters — additional shapes
  {
    slug: "counter-fail",
    description:
      "Count the number of times the streamer has lost a round today and show it on" +
      " the overlay.",
    tier: "B",
    archetype: "chat-driven-counter",
  },
  {
    slug: "counter-viewer-leaderboard",
    description:
      "Track how many times each chatter has typed in chat today; show the top five" +
      " on the overlay.",
    tier: "B",
    archetype: "chat-driven-counter",
  },

  // Spotlight variants
  {
    slug: "spotlight-pick-then-show",
    description:
      "Pick a random chatter every minute and put their avatar / display name on the" +
      " overlay for 30 seconds.",
    tier: "B",
    archetype: "spotlight",
  },
  {
    slug: "spotlight-celebrate-milestone",
    description:
      "The hundredth chatter of the stream gets a special spotlight with confetti.",
    tier: "B",
    archetype: "spotlight",
  },

  // Soundboard variants
  {
    slug: "soundboard-keybind",
    description:
      "A 4-pad soundboard that I trigger with number keys 1-4 instead of clicking the" +
      " overlay.",
    tier: "B",
    archetype: "soundboard",
  },
  {
    slug: "soundboard-chat-triggered",
    description:
      "Sound effects for chat events: sub jingle, raid fanfare, hype music on a big" +
      " emote spam.",
    tier: "B",
    archetype: "soundboard",
  },

  // Boundary cases — these are the ones the rubric marks "ships after one revision"
  // when the model gets them right but not in one shot.
  {
    slug: "boundary-partial-yes",
    description:
      "Only the first ten viewers can watch, and everyone else's messages get read" +
      " aloud.",
    tier: "B",
    archetype: "chat-as-single-agent",
  },
  {
    slug: "boundary-additive-overlay",
    description:
      "Add a wobble effect to my webcam whenever chat spams the same emote.",
    tier: "B",
    archetype: "spotlight",
  },
  {
    slug: "boundary-button-on-existing-timer",
    description:
      "A countdown timer on my stream that chat can add a minute to by typing !add.",
    tier: "B",
    archetype: "chat-driven-counter",
  },
  {
    slug: "boundary-multi-control",
    description:
      "I press one button to roll a dice and read the result aloud, and another to" +
      " flip a coin; both results show on the overlay.",
    tier: "B",
    archetype: "soundboard",
  },
];

/** All cases, tier A first. Used when the runner is told to run everything. */
export const ALL: Case[] = [...TIER_A, ...TIER_B.slice(TIER_A.length)];
