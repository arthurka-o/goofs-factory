import type { GoofTestCase } from "@goofs/goof-sdk";
import { CELLS_TEXT_ID, CELL_PREFIX, SIZE_ID } from "./controls";
import type { State } from "./state";

/**
 * The board is the goof, so these assert on the board: that a square can be marked and
 * unmarked, that a row wins, that writing the squares does not disturb the marks, and that
 * shuffling keeps the same squares.
 *
 * The generation run that produced a bingo whose board could not be written on passed every
 * static check there is. The first test here is the one that would have caught it.
 */
const row = (n: number) => `square ${n}`;
const cellsText = (count: number) =>
  Array.from({ length: count }, (_, i) => row(i)).join("\n");

const tests: GoofTestCase<State>[] = [
  {
    name: "a square can be marked and unmarked from the panel",
    async run(test) {
      const handled = await test.press(`${CELL_PREFIX}7`, "7");

      test.assert(handled, "pressing a square must be wired to something");
      test.assertEqual(test.state().marked, [7], "the square the streamer pressed is marked");

      await test.press(`${CELL_PREFIX}7`, "7");
      test.assertEqual(test.state().marked, [], "pressing it again takes the mark off");
    },
  },

  {
    name: "the streamer can write the squares",
    async run(test) {
      await test.press(CELLS_TEXT_ID, cellsText(25));

      test.assertEqual(test.state().cells[0], row(0), "the first square says what was written");
      test.assertEqual(test.state().cells.length, 25, "the board keeps its size");
    },
  },

  {
    name: "writing the squares does not move the marks",
    async run(test) {
      await test.press(`${CELL_PREFIX}3`, "3");
      await test.press(CELLS_TEXT_ID, cellsText(25));

      test.assertEqual(test.state().marked, [3], "a square keeps its position when renamed");
    },
  },

  {
    name: "a completed row is a winning line",
    async run(test) {
      for (const index of [0, 1, 2, 3, 4]) {
        await test.press(`${CELL_PREFIX}${index}`, String(index));
      }

      test.assertEqual(test.state().lines, [[0, 1, 2, 3, 4]], "the top row wins");
    },
  },

  {
    name: "shuffling keeps the same squares and clears the marks",
    async run(test) {
      await test.press(CELLS_TEXT_ID, cellsText(25));
      await test.press(`${CELL_PREFIX}0`, "0");

      // Every draw returns 0, which makes Fisher-Yates' swap partner the first unshuffled
      // index every time — a fixed, predictable rotation rather than "some order".
      test.random([0]);
      await test.press("shuffle");

      const cells = test.state().cells;
      test.assertEqual(
        [...cells].sort(),
        Array.from({ length: 25 }, (_, i) => row(i)).sort(),
        "a shuffle reorders the squares, it does not invent or drop any"
      );
      test.assert(
        cells.some((cell, index) => cell !== row(index)),
        "a shuffle that leaves every square where it was is not a shuffle"
      );
      test.assertEqual(test.state().marked, [], "the marks come off a reshuffled board");
    },
  },

  {
    name: "resizing the board clears the marks",
    async run(test) {
      await test.press(`${CELL_PREFIX}7`, "7");
      await test.press(SIZE_ID, 4);

      test.assertEqual(test.state().size, 4, "the board is the size the streamer asked for");
      test.assertEqual(test.state().cells.length, 16, "and has that many squares");
      test.assertEqual(test.state().marked, [], "index 7 is a different square now");
    },
  },
];

export default tests;
