import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";
import { initialState, type State } from "./state";

export const BOARD_ID = "board";
/** A grid press arrives as `<gridId>:<cellId>`, so this is what `onPrefix` listens for. */
export const CELL_PREFIX = `${BOARD_ID}:`;

/**
 * Editing squares is *operating* the board, not configuring the instance — so these are
 * declared as a group, which is what puts them on the desk beside the board instead of in the
 * rail with the OBS URL. Without it the panel places by kind and a text field reads as config.
 */
export const EDITOR_GROUP = "Edit squares";

export const SQUARE_PICK_ID = "editSquare";
export const SQUARE_TEXT_ID = "squareText";

/**
 * Which square the streamer is editing, from the picker's persisted value.
 *
 * Returns null rather than guessing when the value is missing or out of range — the board can
 * shrink under a stored value, and renaming whatever happens to be at index 0 instead would be
 * a quiet way to ruin a board.
 */
export function pickedSquare(state: State, value: ControlValue | undefined): number | null {
  const index = typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isInteger(index)) return null;
  if (index < 0 || index >= state.cells.length) return null;
  return index;
}

/**
 * The board is a control, not 25 loose buttons — and it is rebuilt from state and
 * re-declared every time a square is marked or renamed, so the panel shows what is actually
 * on the board.
 *
 * This is why controls are published rather than statically declared. A fixed list could
 * express neither "one control per cell" nor "the labels changed"; a goof has to be able to
 * invent controls for whatever the streamer described.
 *
 * Editing a square's text is a picker plus a text field rather than click-the-square-then-type.
 * A grid press already means "mark", and a cell's presentational `state` is the only thing that
 * could show which square was selected — the panel styles `"marked"` and nothing else, so a
 * selection would be invisible. The picker also survives a reload for free, because a valued
 * control's value is persisted on the instance.
 */
export function buildControls(
  state: State,
  picked: ControlValue | undefined = undefined
): ControlDescriptor[] {
  const index = pickedSquare(state, picked);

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
      id: SQUARE_PICK_ID,
      kind: "select",
      label: "Square to edit",
      group: EDITOR_GROUP,
      // Numbered from 1 because the panel shows a board, not an array.
      options: state.cells.map((label, i) => ({ value: String(i), label: `${i + 1} · ${label}` })),
      defaultValue: "0",
    },
    {
      id: SQUARE_TEXT_ID,
      kind: "text",
      label: "Square text",
      group: EDITOR_GROUP,
      // The goof cannot write a control's value — only the streamer's input sets it — so the
      // current text is shown as a placeholder rather than pre-filled.
      placeholder: index === null ? "Pick a square first" : state.cells[index],
    },
    {
      id: "restoreSquares",
      kind: "button",
      label: "Restore default squares",
      group: EDITOR_GROUP,
    },
  ];
}

/** The manifest stored on the definition version, so the panel renders before a first run. */
export const controls: ControlDescriptor[] = buildControls(initialState);
