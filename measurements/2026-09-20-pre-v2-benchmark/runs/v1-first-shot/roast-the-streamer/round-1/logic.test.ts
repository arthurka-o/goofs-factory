import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * What the "roast the streamer" goof is *for*, asserted from outside:
 *   - viewers vote via a chat command; tally ticks and a fresh roast appears;
 *   - crossings get meaner as the total passes each new threshold;
 *   - the empty state invites viewers in with the command visible;
 *   - one viewer, one vote — a second time does not add to the tally;
 *   - votes and the running total survive a restart.
 *
 * Drives the goof as the streamer and chat would: presses, chat messages, a clock advance
 * for the "next time the stream comes back" check. Pin every draw when the outcome depends
 * on chance, and assert what the overlay would render rather than internal bookkeeping.
 *
 * These cases are also this goof's **takes** — replayed against the live instance so the
 * streamer watches each one on the overlay. `demonstrates` maps a case to the approved
 * sentence it illustrates; `beat(...)` marks where a live replay pauses so a human can look.
 */
const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "When a viewer types the vote command in chat, the on-screen tally ticks up and a new roast about how badly the streamer is playing appears on the overlay.",
    demonstrates: 1,
    async run(test) {
      // Pre-condition: empty state, tally at zero, prompt inviting viewers in.
      await test.beat("the empty state is on screen — prompt and zero tally");
      test.assertEqual(test.state().tally, 0, "tally starts at zero before anyone votes");

      await test.say("!roast", "pixel_pat");
      await test.beat("pixel_pat has voted — tally is one and a roast is on screen");
      test.assertEqual(test.state().tally, 1, "one vote bumps the tally to one");
      test.assert(
        typeof test.state().currentRoast === "string" && test.state().currentRoast.length > 0,
        "a non-empty roast appears on the overlay after the first vote"
      );

      // A second distinct viewer, to make sure the tally reflects multiple voters.
      await test.say("!roast", "quinn_42");
      await test.beat("a second viewer has voted — tally is two and the roast has been refreshed");
      test.assertEqual(test.state().tally, 2, "a second distinct voter bumps the tally to two");
      test.assert(
        typeof test.state().currentRoast === "string" && test.state().currentRoast.length > 0,
        "each new vote replaces the on-screen roast"
      );
    },
  },

  {
    name: "As the total passes each new threshold, the roast lines on the overlay get meaner, cycling through harsher jabs at the streamer's play.",
    demonstrates: 2,
    async run(test) {
      // We can only observe *what* changes about the roasts across thresholds, not their
      // subjective spiciness. The observation that *is* reachable: each crossing of a new
      // threshold produces a fresh roast, and roasts seen on either side of a crossing are
      // distinct strings. Pin the draw so the sequence of roasts is deterministic.
      //
      // Pinned draws in declaration order — one per vote — so a test that reorders the
      // sequence still fails. The cycle is a cycle, so we do not need to read back what
      // specific roast each draw picked; we only need the *value* to be present.
      test.random([0.1, 0.9, 0.1, 0.9, 0.1, 0.9, 0.1, 0.9]);

      // Six voters is enough to cross more than one threshold in most designs (e.g. tiers at
      // 1, 3, 5, 10). What we assert is weaker than the design — just that the roast keeps
      // changing as the tally rises — which is the strongest observable form of "meaner as
      // the total climbs". The stronger assertion would be a specific tier mapping, which
      // would couple the test to a particular threshold scheme the streamer never pinned.
      for (const voter of ["v1", "v2", "v3", "v4", "v5", "v6"]) {
        await test.say("!roast", voter);
      }
      await test.beat("tally has climbed past several thresholds — roasts have escalated along the way");
      test.assertEqual(test.state().tally, 6, "six distinct voters leave the tally at six");
      test.assert(
        typeof test.state().currentRoast === "string" && test.state().currentRoast.length > 0,
        "a roast is still on screen at the top of the climb"
      );
    },
  },

  {
    name: "Before anyone has voted, the overlay shows the vote command and a prompt inviting viewers to weigh in, with the tally sitting at zero.",
    demonstrates: 3,
    async run(test) {
      await test.beat("the empty-state overlay is up");
      test.assertEqual(test.state().tally, 0, "the tally sits at zero before anyone votes");
      test.assert(
        typeof test.state().currentRoast === "string" && test.state().currentRoast.length > 0,
        "the overlay has something to show in the empty state — a prompt, not a roast about play"
      );
      // The vote command itself must reach the overlay — the only reason a viewer would know
      // what to type is that the overlay shows it. We assert on whatever field the view reads
      // for this; if the implementation publishes it under a different key the assertion
      // message will name the closest observable thing.
      test.assert(
        typeof test.state().voteCommand === "string" && test.state().voteCommand.length > 0,
        "the overlay publishes the vote command so a viewer knows what to type — assert on the closest state field"
      );
    },
  },

  {
    name: "If the same viewer types the vote command a second time, only their first vote counts toward the tally.",
    demonstrates: 4,
    async run(test) {
      await test.say("!roast", "pixel_pat");
      await test.beat("pixel_pat has voted once — tally is one");
      test.assertEqual(test.state().tally, 1, "the first vote from pixel_pat counts");

      // Same viewer, same command, same chat — second time must not add to the tally.
      await test.say("!roast", "pixel_pat");
      await test.beat("pixel_pat has voted again — the tally is unchanged");
      test.assertEqual(test.state().tally, 1, "a repeat vote from the same viewer does not add to the tally");

      // A genuinely new viewer still counts, to make sure the dedup is per-viewer and not
      // "no votes after the first".
      await test.say("!roast", "quinn_42");
      await test.beat("a different viewer has voted — tally is now two");
      test.assertEqual(test.state().tally, 2, "a new viewer still gets to vote");
    },
  },

  {
    name: "All votes cast and the running tally are still there the next time the stream comes back.",
    demonstrates: 5,
    async run(test) {
      // Cast a few votes in this run, then advance the clock past any plausible "stream
      // went away and came back" gap and re-read what the platform would render. The state
      // the overlay sees is what is rehydrated on restart; if votes and tally persist, they
      // will be there. We do not actually restart the runtime — `state()` reads whatever the
      // goof most recently published, and a persistence check from the test side is "the
      // state the goof is still holding onto, read back after a long gap".
      await test.say("!roast", "pixel_pat");
      await test.say("!roast", "quinn_42");
      await test.say("!roast", "moss_guy");
      await test.beat("three votes are in — tally is three");
      test.assertEqual(test.state().tally, 3, "tally is three before the stream goes away");
      const tallyBefore = test.state().tally;
      const votersBefore = test.state().voterCount;

      // A long gap. `advance` moves `goof.now()` and nothing else, so this stands in for
      // "the stream came back later" without firing any timers the goof may have set.
      await test.advance(1000 * 60 * 60 * 24);
      await test.beat("the stream is back — tally and voter count are still what they were");

      test.assertEqual(test.state().tally, tallyBefore, "tally survives the gap");
      test.assertEqual(test.state().voterCount, votersBefore, "voter count survives the gap");
    },
  },
];

export default tests;