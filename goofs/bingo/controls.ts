import type { ControlDescriptor } from "@goofs/goof-sdk";
import { initialState, type State } from "./state";

export const BOARD_ID = "board";
/** A grid press arrives as `<gridId>:<cellId>`, so this is what `onPrefix` listens for. */
export const CELL_PREFIX = `${BOARD_ID}:`;

/**
 * The board is a control, not 25 loose buttons — and it is rebuilt from state and
 * re-declared every time a square is marked, so the panel shows what is actually marked.
 *
 * This is why controls are published rather than statically declared. A fixed list could
 * express neither "one control per cell" nor "the labels changed"; a goof has to be able to
 * invent controls for whatever the streamer described.
 */
export function buildControls(state: State): ControlDescriptor[] {
  return [
    {
      id: "board",
      kind: "grid",
      label: "Bingo board",
      rows: state.size,
      cols: state.size,
      cells: state.cells.map((label, index) => ({
        id: String(index),
        label,
        state: state.marked.includes(index) ? "marked" : undefined,
      })),
    },
    { id: "shuffle", kind: "button", label: "Shuffle squares" },
    { id: "clearBoard", kind: "button", label: "Clear marks", variant: "danger" },
  ];
}

/** The manifest stored on the definition version, so the panel renders before a first run. */
export const controls: ControlDescriptor[] = buildControls(initialState);
