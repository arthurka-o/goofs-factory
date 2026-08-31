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
  | "audio"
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

/**
 * A sound the streamer assigns from their asset library, and that the panel can fire.
 *
 * The persisted value is the URL the platform stored the clip at, exactly like {@link
 * ImageControl}. What is different is that *pressing* this control plays that clip through the
 * overlay's audio path — the same platform-owned path `tts.speak` uses, so the goof's code
 * never sees an audio URL and never wires up Web Audio. Assigning a clip and firing it are the
 * same act: dispatching this control with a URL sets it and plays it; dispatching it again
 * with the stored URL replays it.
 *
 * A goof does **not** need to handle this control for the sound to play — the platform plays
 * it on the press. A goof only needs a handler if it wants to *also* react (update state for
 * the view, count presses). That is why a pure soundboard — twelve of these and nothing else
 * — is a goof with an empty `logic.ts` body beyond `controls.declare`, no capability, and
 * possibly no view.
 *
 * Playback on a streamer's own press is not external reach, so a goof that only wires pads
 * declares nothing. A goof that decides *itself* when to play a clip — `goof.audio.play`,
 * naming one of these controls — is a different act and declares the `audio` capability.
 */
export interface AudioControl extends ControlBase {
  kind: "audio";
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
  | AudioControl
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
