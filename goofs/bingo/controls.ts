import type { ControlDescriptor } from "@goofs/goof-sdk";
import { EMPTY_CELL, initialState, type State } from "./state";

export const BOARD_ID = "board";
/** A grid press arrives as `<gridId>:<cellId>`, so this is what `onPrefix` listens for. */
export const CELL_PREFIX = `${BOARD_ID}:`;

/**
 * Editing the board is *operating* it, not configuring the instance — so these are declared as
 * a group, which is what puts them on the desk beside the board instead of in the rail with the
 * OBS URL. Without it the panel places by kind and a text field reads as config.
 */
export const EDITOR_GROUP = "Edit squares";

export const CELLS_TEXT_ID = "cellsText";
export const SIZE_ID = "size";

export const MIN_SIZE = 3;
export const MAX_SIZE = 8;

/** The board as text, one square per line — the whole board editable in one place. */
export function cellsToText(cells: string[]): string {
  return cells.join("\n");
}

/**
 * Text back to squares, normalized to exactly `count` of them.
 *
 * Lines are taken as written, including blanks: a half-filled board is the normal state of one
 * being written live, and dropping blank lines would renumber every square below the gap while
 * the streamer was typing. Too few lines pad with empties, too many truncate, so the board and
 * the size control can never disagree about how many squares exist.
 */
export function textToCells(text: string, count: number): string[] {
  const lines = text.split("\n").map((line) => line.trim());
  return Array.from({ length: count }, (_, i) => lines[i] ?? EMPTY_CELL);
}

/**
 * The board is a control, not 25 loose buttons — and it is rebuilt from state and re-declared
 * every time a square is marked, renamed or the board resized, so the panel shows what is
 * actually on the board.
 *
 * This is why controls are published rather than statically declared. A fixed list could
 * express neither "one control per cell" nor "the labels changed" nor "there are 64 of them
 * now"; a goof has to be able to invent controls for whatever the streamer described.
 */
export function buildControls(state: State): ControlDescriptor[] {
  return [
    {
      id: BOARD_ID,
      kind: "grid",
      label: "Bingo board",
      rows: state.size,
      cols: state.size,
      cells: state.cells.map((label, i) => ({
        id: String(i),
        label,
        state: state.marked.includes(i) ? "marked" : undefined,
      })),
    },
    { id: "shuffle", kind: "button", label: "Shuffle squares" },
    { id: "clearBoard", kind: "button", label: "Clear marks", variant: "danger" },
    {
      id: SIZE_ID,
      kind: "number",
      label: `Board size (${MIN_SIZE}–${MAX_SIZE} per side)`,
      group: EDITOR_GROUP,
      min: MIN_SIZE,
      max: MAX_SIZE,
      step: 1,
      defaultValue: initialState.size,
    },
    {
      id: CELLS_TEXT_ID,
      kind: "text",
      label: "Squares, one per line",
      group: EDITOR_GROUP,
      multiline: true,
      placeholder: "One square per line",
    },
    {
      id: "clearSquares",
      kind: "button",
      label: "Clear all squares",
      group: EDITOR_GROUP,
      variant: "danger",
    },
  ];
}

/** The manifest stored on the definition version, so the panel renders before a first run. */
export const controls: ControlDescriptor[] = buildControls(initialState);
