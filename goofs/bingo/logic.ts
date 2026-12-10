import type { GoofContext } from "@goofs/goof-sdk";
import {
  buildControls,
  CELLS_TEXT_ID,
  CELL_PREFIX,
  cellsToText,
  MAX_SIZE,
  MIN_SIZE,
  SIZE_ID,
  textToCells,
} from "./controls";
import { EMPTY_CELL, type State } from "./state";

/** Reaches for nothing outside itself (no chat, viewer pool, TTS, or LLM) and needs no credentials, so it can run in CI on every commit. */
export default function start(goof: GoofContext<State>) {
  const republish = (next: State) => {
    // Controls must be re-declared on every change: the panel renders only the current declaration.
    goof.controls.declare(buildControls(next));

    // Every path that changes the board must write the text back, or the textarea desyncs from the board.
    goof.controls.set(CELLS_TEXT_ID, cellsToText(next.cells));
    goof.controls.set(SIZE_ID, next.size);
  };

  republish(goof.state.get());

  goof.controls.onPrefix(CELL_PREFIX, (controlId) => {
    const index = Number(controlId.slice(CELL_PREFIX.length));
    if (!Number.isInteger(index)) return;

    const state = goof.state.get();
    if (index < 0 || index >= state.cells.length) return;

    const marked = state.marked.includes(index)
      ? state.marked.filter((i) => i !== index)
      : [...state.marked, index].sort((a, b) => a - b);

    const next: State = { ...state, marked, lines: winningLines(state.size, marked) };
    void goof.state.publish({ marked: next.marked, lines: next.lines });
    republish(next);
  });

  /** Renaming squares keeps marks by position and normalizes the cell count to the current size. */
  goof.controls.on(CELLS_TEXT_ID, (value) => {
    if (typeof value !== "string") return;

    const state = goof.state.get();
    const cells = textToCells(value, state.cells.length);

    void goof.state.publish({ cells });
    republish({ ...state, cells });
  });

  /**
   * Resizing clears the marks, unlike renaming: a mark is an index, and at a different width
   * index 7 is a different square. Keeping them would silently move every mark on the board.
   */
  goof.controls.on(SIZE_ID, (value) => {
    const requested = typeof value === "number" ? Math.round(value) : Number.NaN;
    if (!Number.isInteger(requested)) return;

    const size = Math.min(MAX_SIZE, Math.max(MIN_SIZE, requested));
    const state = goof.state.get();
    if (size === state.size) return;

    // Existing squares keep their text; growing the board adds empties for the streamer to
    // fill, and shrinking it drops the tail.
    const cells = textToCells(cellsToText(state.cells), size * size);
    const next: State = { ...state, size, cells, marked: [], lines: [] };

    void goof.state.publish({ size, cells, marked: [], lines: [] });
    republish(next);
  });

  goof.controls.on("shuffle", () => {
    const state = goof.state.get();
    // The *current* cells, not the defaults: a shuffle that silently discarded the squares
    // the streamer wrote would make the editor useless.
    const cells = shuffle(state.cells, goof.random);
    const next: State = { ...state, cells, marked: [], lines: [] };
    void goof.state.publish({ cells, marked: [], lines: [] });
    republish(next);
  });

  goof.controls.on("clearSquares", () => {
    const state = goof.state.get();
    const cells = state.cells.map(() => EMPTY_CELL);
    const next: State = { ...state, cells, marked: [], lines: [] };
    void goof.state.publish({ cells, marked: [], lines: [] });
    republish(next);
  });

  goof.controls.on("clearBoard", () => {
    const state = goof.state.get();
    void goof.state.publish({ marked: [], lines: [] });
    republish({ ...state, marked: [], lines: [] });
  });
}

function winningLines(size: number, marked: number[]): number[][] {
  const isMarked = (index: number) => marked.includes(index);
  const lines: number[][] = [];

  for (let row = 0; row < size; row++) {
    const indices = Array.from({ length: size }, (_, col) => row * size + col);
    if (indices.every(isMarked)) lines.push(indices);
  }
  for (let col = 0; col < size; col++) {
    const indices = Array.from({ length: size }, (_, row) => row * size + col);
    if (indices.every(isMarked)) lines.push(indices);
  }

  const down = Array.from({ length: size }, (_, i) => i * size + i);
  if (down.every(isMarked)) lines.push(down);

  const up = Array.from({ length: size }, (_, i) => i * size + (size - 1 - i));
  if (up.every(isMarked)) lines.push(up);

  return lines;
}

/**
 * Fisher-Yates, drawing from the platform rather than from `Math.random`, so a run of this
 * goof can be reproduced. Nothing on stream can tell the difference; a test can.
 */
function shuffle(cells: string[], random: () => number): string[] {
  const out = [...cells];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
