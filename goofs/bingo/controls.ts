import type { ControlDescriptor } from "@goofs/goof-sdk";
import { EMPTY_CELL, initialState, type State } from "./state";

export const BOARD_ID = "board";
/** A grid press arrives as `<gridId>:<cellId>`, so this is what `onPrefix` listens for. */
export const CELL_PREFIX = `${BOARD_ID}:`;

export const EDITOR_GROUP = "Edit squares";

export const CELLS_TEXT_ID = "cellsText";
export const SIZE_ID = "size";

export const MIN_SIZE = 3;
export const MAX_SIZE = 8;

/** The board as text, one square per line — the whole board editable in one place. */
export function cellsToText(cells: string[]): string {
  return cells.join("\n");
}

/** Blank lines are kept as empty squares, so square indices never shift mid-typing; too few lines pad with empties, too many truncate to `count`. */
export function textToCells(text: string, count: number): string[] {
  const lines = text.split("\n").map((line) => line.trim());
  return Array.from({ length: count }, (_, i) => lines[i] ?? EMPTY_CELL);
}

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
