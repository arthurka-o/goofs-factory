/**
 * Controls are a *published* surface, exactly like overlay state: a goof calls
 * `goof.controls.declare(list)` at startup and may call it again at any time. The panel
 * renders whatever the current list is.
 *
 * A static list would be the obvious design and it is wrong — bingo needs to mark one of 25
 * squares, chess needs a control per piece, and the whole premise is that the LLM invents
 * controls for whatever the streamer described. No compile-time union can express that, so
 * the wire format stays `{ controlId, value }`: open by construction, never enumerated by
 * the platform.
 */

/** The only value shapes a control can carry over the wire. */
export type ControlValue = string | number | boolean | null;

export type ControlKind =
  | "button"
  | "text"
  | "number"
  | "toggle"
  | "select"
  | "image"
  | "grid";

interface ControlBase {
  /**
   * Free-form. `cell:7` and `piece:e4` are normal — ids are how generated control families
   * address themselves, and `onPrefix` is how a goof handles them in bulk.
   */
  id: string;
  label: string;
  /** Optional grouping hint for the panel. Purely presentational. */
  group?: string;
}

/** A transient action. Carries no persisted value. */
export interface ButtonControl extends ControlBase {
  kind: "button";
  /** Panel styling hint for destructive actions. */
  variant?: "default" | "danger";
}

export interface TextControl extends ControlBase {
  kind: "text";
  placeholder?: string;
  defaultValue?: string;
  multiline?: boolean;
}

export interface NumberControl extends ControlBase {
  kind: "number";
  min?: number;
  max?: number;
  step?: number;
  defaultValue?: number;
}

export interface ToggleControl extends ControlBase {
  kind: "toggle";
  defaultValue?: boolean;
}

export interface SelectControl extends ControlBase {
  kind: "select";
  options: Array<{ value: string; label: string }>;
  defaultValue?: string;
}

/** Image upload. The persisted value is the URL the platform stored it at. */
export interface ImageControl extends ControlBase {
  kind: "image";
  defaultValue?: string;
}

export interface GridCell {
  /** Appended to the control id to form the dispatched id, e.g. `board` + `7` -> `board:7`. */
  id: string;
  label?: string;
  /** Free-form presentational state, e.g. "marked". The platform does not interpret it. */
  state?: string;
}

/**
 * A board-shaped control. Exists because 25 loose buttons would be a bad panel, and
 * board-shaped goofs (bingo, chess) are common enough in the catalog to earn a kind.
 * Pressing a cell dispatches `{ controlId: "<id>:<cellId>", value: <cellId> }`, so a goof
 * handles the whole board with one `onPrefix`.
 */
export interface GridControl extends ControlBase {
  kind: "grid";
  rows: number;
  cols: number;
  cells: GridCell[];
}

export type ControlDescriptor =
  | ButtonControl
  | TextControl
  | NumberControl
  | ToggleControl
  | SelectControl
  | ImageControl
  | GridControl;

/**
 * Buttons and grid presses are transient actions; every other kind carries a value that
 * persists on the *instance* and is restored on next start. That is what lets two streamers
 * run the same library definition with different voices, board sizes, or viewer caps
 * without a separate config mechanism.
 */
export function isValuedKind(kind: ControlKind): boolean {
  return kind !== "button" && kind !== "grid";
}

/** The declared default for a valued control, used before the streamer has set one. */
export function defaultValueOf(descriptor: ControlDescriptor): ControlValue | undefined {
  return "defaultValue" in descriptor ? descriptor.defaultValue : undefined;
}
