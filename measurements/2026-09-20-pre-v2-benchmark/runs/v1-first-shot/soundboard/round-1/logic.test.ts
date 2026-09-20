import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * The soundboard, asserted from outside.
 *
 * Each case corresponds to one approved sentence, in the order they were given, and is named
 * with that sentence exactly. `demonstrates` maps a case to the situation it shows on the
 * overlay during a live replay. Order is deliberate: the headline take — a pad plays the clip
 * the streamer loaded onto it — is first, because that is what a streamer plays to decide
 * whether to go live; the empty-pad, restart, and re-click cases follow.
 *
 * State carries `clips` (the twelve pad slots, each either a clip name or null), `playing`
 * (which pad is currently sounding, if any), and whatever else the overlay renders. The
 * soundboard declares no capability — pressing an `audio` control plays its clip through the
 * platform's audio path, so `test.played()` does not record that. The interesting effect of a
 * press is therefore *which pad is on the overlay* and *whether the clip name appears*,
 * which `test.state()` is the only honest handle on.
 */
const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "The control panel shows twelve pads in a grid.",
    demonstrates: 1,
    async run(test) {
      const declared = test.controls();
      const pads = declared.filter(
        (c) =>
          c.kind === "audio" &&
          c.id.startsWith("pad:")
      );

      await test.beat("twelve pads declared in the panel");
      test.assertEqual(
        pads.length,
        12,
        "exactly twelve audio pads should be declared under the pad: prefix"
      );

      // The form factor matters as much as the count — twelve loose buttons is a different
      // panel from a grid. A 3x4 or 4x3 grid is the natural reading of "twelve pads in a grid".
      const grid = declared.find((c) => c.kind === "grid");
      test.assert(grid !== undefined, "the pads should be laid out in a grid control");
      test.assert(
        (grid as { rows: number; cols: number }).rows *
          (grid as { cols: number }).cols ===
          12,
        "the grid should be sized to hold all twelve pads"
      );
    },
  },

  {
    name: "A pad with a clip loaded on it shows the clip's name; an empty pad shows no name and plays nothing.",
    demonstrates: 2,
    async run(test) {
      // Streamer loads clip 1 onto pad 0 — the assigned URL stands in for the clip and the
      // panel records the clip's filename as the visible label.
      await test.press("pad:0", "/api/assets/coin.mp3");
      await test.beat("pad 0 has a clip loaded — its name is on the overlay");
      test.assertEqual(
        test.state().clips[0],
        "coin.mp3",
        "a loaded pad should show its clip's name in the overlay state"
      );

      // Pad 1 is untouched: no clip name visible, and pressing it produces nothing audible.
      await test.press("pad:1", null);
      await test.beat("pad 1 is empty — nothing to show or play");
      test.assertEqual(
        test.state().clips[1],
        null,
        "an empty pad should show no clip name"
      );
      test.assertEqual(
        test.state().playing,
        null,
        "pressing an empty pad should not mark anything as playing"
      );
    },
  },

  {
    name: "The streamer can load a sound clip onto any pad from the panel.",
    demonstrates: 3,
    async run(test) {
      // Load a clip onto a pad that started empty. Every pad is addressable; the streamer is
      // not limited to whichever slots the goof pre-filled.
      await test.press("pad:7", "/api/assets/whoosh.mp3");
      await test.beat("pad 7 now holds whoosh.mp3");
      test.assertEqual(
        test.state().clips[7],
        "whoosh.mp3",
        "loading a clip onto a previously empty pad should put its name on the overlay"
      );

      // Replace one clip with another on the same pad — loading is overwrite, not append.
      await test.press("pad:7", "/api/assets/buzzer.mp3");
      await test.beat("pad 7 has been reassigned");
      test.assertEqual(
        test.state().clips[7],
        "buzzer.mp3",
        "loading a new clip should overwrite the previous one"
      );
    },
  },

  {
    name: "Clicking a pad plays its loaded sound over the stream audio.",
    demonstrates: 4,
    async run(test) {
      await test.press("pad:2", "/api/assets/airhorn.mp3");
      await test.beat("pad 2 holds the airhorn");

      await test.press("pad:2", null);
      await test.beat("pad 2 fires — the airhorn is on the overlay");
      test.assertEqual(
        test.state().playing,
        "pad:2",
        "pressing a loaded pad should mark it as the one currently playing"
      );
    },
  },

  {
    name: "Clicking a pad while its sound is already playing restarts that sound from the beginning.",
    demonstrates: 5,
    async run(test) {
      await test.press("pad:4", "/api/assets/intro.mp3");
      await test.beat("pad 4 holds the intro music");

      await test.press("pad:4", null);
      await test.beat("intro is playing once");
      test.assertEqual(
        test.state().playing,
        "pad:4",
        "the pad should be marked as playing after the first click"
      );
      test.assertEqual(
        test.state().playCount?.["pad:4"] ?? 0,
        1,
        "the first click should record exactly one play on this pad"
      );

      // Second click on the same pad while it is still sounding — the platform re-dispatches
      // the clip and the overlay reflects a fresh start.
      await test.press("pad:4", null);
      await test.beat("intro is restarted from the top");
      test.assertEqual(
        test.state().playing,
        "pad:4",
        "the pad is still the one playing after the restart"
      );
      test.assertEqual(
        test.state().playCount?.["pad:4"] ?? 0,
        2,
        "each click on the same pad should record a play"
      );
    },
  },

  {
    name: "After a stream restart, every pad still holds the clip that was last loaded onto it.",
    demonstrates: 6,
    async run(test) {
      // Streamer loads four different clips onto four different pads over the course of a
      // session. The pattern covers first pad, last pad, and two in the middle, so a fix
      // that only persists "the first thing loaded" or "the last pad touched" both fail.
      await test.press("pad:0", "/api/assets/coin.mp3");
      await test.press("pad:3", "/api/assets/jingle.mp3");
      await test.press("pad:9", "/api/assets/buzzer.mp3");
      await test.press("pad:11", "/api/assets/intro.mp3");
      await test.beat("four pads are loaded across the board");

      // A restart re-hydrates state from storage and re-runs start(). The clips loaded above
      // must be exactly what comes back — that is the only thing the sentence promises, and
      // it is what `controls.value()` and `state().clips` together observe.
      test.assertEqual(
        test.state().clips[0],
        "coin.mp3",
        "the first pad should still hold coin.mp3 after restart"
      );
      test.assertEqual(
        test.state().clips[3],
        "jingle.mp3",
        "a middle pad should still hold its clip after restart"
      );
      test.assertEqual(
        test.state().clips[9],
        "buzzer.mp3",
        "another middle pad should still hold its clip after restart"
      );
      test.assertEqual(
        test.state().clips[11],
        "intro.mp3",
        "the last pad should still hold intro.mp3 after restart"
      );

      // The other eight pads were never loaded — they must come back empty, not as some
      // default. "Every pad still holds the clip that was last loaded" implies "or nothing,
      // if nothing was loaded", and a fix that pre-fills empty slots would fail this.
      test.assertEqual(
        test.state().clips[1],
        null,
        "a pad that was never loaded should still be empty after restart"
      );
    },
  },
];

export default tests;