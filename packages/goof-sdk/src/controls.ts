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

/** A dispatch that ran no handler on a polled control is a success, not a dead button: the value persisted and the pull will use it. */
interface ValuedControlBase extends ControlBase {
  /** `polled` means the value is read on demand via `controls.value(id)`; `on(...)` is optional and not exclusive — a control may be both pulled and subscribed. */
  polled?: boolean;
}

/** A transient action. Carries no persisted value. */
export interface ButtonControl extends ControlBase {
  kind: "button";
  /** Panel styling hint for destructive actions. */
  variant?: "default" | "danger";
}

export interface TextControl extends ValuedControlBase {
  kind: "text";
  placeholder?: string;
  defaultValue?: string;
  multiline?: boolean;
}

export interface NumberControl extends ValuedControlBase {
  kind: "number";
  min?: number;
  max?: number;
  step?: number;
  defaultValue?: number;
}

export interface ToggleControl extends ValuedControlBase {
  kind: "toggle";
  defaultValue?: boolean;
}

export interface SelectControl extends ValuedControlBase {
  kind: "select";
  options: Array<{ value: string; label: string }>;
  defaultValue?: string;
}

/** Image upload. The persisted value is the URL the platform stored it at. */
export interface ImageControl extends ValuedControlBase {
  kind: "image";
  defaultValue?: string;
}

/**
 * A goof that plays a clip itself (`goof.audio.play` naming an audio control) needs the streamer to
 * have assigned that control a clip; a pure soundboard does not.
 */
export interface AudioControl extends ValuedControlBase {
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

/** Pressing a cell dispatches `{ controlId: "<id>:<cellId>", value: <cellId> }`, so one `onPrefix` handles the whole board. */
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

/** Buttons and grid presses are transient; every other kind persists its value on the instance and restores it on next start. */
export function isValuedKind(kind: ControlKind): boolean {
  return kind !== "button" && kind !== "grid";
}

/** The declared default for a valued control, used before the streamer has set one. */
export function defaultValueOf(descriptor: ControlDescriptor): ControlValue | undefined {
  return "defaultValue" in descriptor ? descriptor.defaultValue : undefined;
}

/** Only valued kinds count as polled: the `in` narrowing ignores `polled` on a descriptor that is not a valued kind. */
export function isPolledControl(descriptor: ControlDescriptor): boolean {
  return "polled" in descriptor && descriptor.polled === true;
}
