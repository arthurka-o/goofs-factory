import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * Acceptance criteria for the bingo board goof, written before the implementation.
 *
 * The board is a fixed 5x5 grid (25 cells). Each cell has a label (the square text the
 * streamer writes) and a marked flag. The streamer writes squares via per-cell text
 * controls (`cell:<index>`), and marks them by pressing the corresponding cell on the
 * board grid (`board:<index>`). Chat shouting is something viewers do on their own; the
 * goof itself does not need to read chat, so these tests don't simulate it.
 */
const tests: GoofTestCase<State>[] = [
  {
    name: "a new board has 25 empty, unmarked cells",
    async run(test) {
      const state = test.state();
      test.assert(state.cells.length === 25, "bingo board should be 5x5");
      test.assert(
        state.cells.every((cell) => cell.label === "" && !cell.marked),
        "all cells start empty and unmarked"
      );
    },
  },

  {
    name: "the streamer can write a square by setting a cell's text",
    async run(test) {
      const handled = await test.press("cell:0", "Free Space");
      test.assert(handled, "cell:0 text control should be handled");
      test.assertEqual(
        test.state().cells[0].label,
        "Free Space",
        "the written square appears in the board state"
      );
    },
  },

  {
    name: "the streamer can mark a cell by pressing it on the board",
    async run(test) {
      const handled = await test.press("board:7", "7");
      test.assert(handled, "board:7 press should be handled");
      test.assertEqual(
        test.state().cells[7].marked,
        true,
        "the pressed cell becomes marked"
      );
    },
  },

  {
    name: "pressing a marked cell again unmarks it",
    async run(test) {
      await test.press("board:7", "7");
      await test.press("board:7", "7");
      test.assertEqual(
        test.state().cells[7].marked,
        false,
        "marking toggles off on second press"
      );
    },
  },

  {
    name: "writing a square does not change its marked state",
    async run(test) {
      await test.press("board:3", "3");
      await test.press("cell:3", "Just Chatting");
      test.assertEqual(
        test.state().cells[3].marked,
        true,
        "editing a label should not clear the mark"
      );
      test.assertEqual(
        test.state().cells[3].label,
        "Just Chatting",
        "the label is updated while the mark persists"
      );
    },
  },
];

export default tests;