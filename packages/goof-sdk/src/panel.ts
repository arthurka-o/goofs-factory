import type { ReactNode } from "react";
import type { JsonValue } from "./json.js";

export type PanelNodeKind =
  | "ui.screen"
  | "ui.row"
  | "ui.column"
  | "ui.stack"
  | "ui.card"
  | "ui.text"
  | "ui.stat"
  | "ui.button"
  | "ui.toggle"
  | "ui.slider"
  | "ui.select"
  | "ui.input"
  | "ui.badge"
  | "ui.divider"
  | "ui.spacer"
  | "ui.scroll"
  | "ui.tabs"
  | "ui.list";

/** Binds a panel prop to a state path. */
export interface StateBinding {
  readonly $bind: string;
}

/** Binds a panel prop to an action id the host dispatches. */
export interface ActionBinding {
  readonly $action: string;
}

export type PanelProp = JsonValue | StateBinding | ActionBinding;

export interface PanelNode {
  readonly id: string;
  readonly kind: PanelNodeKind;
  readonly props: Readonly<Record<string, PanelProp>>;
  readonly children: readonly string[];
}

export type PanelUiNode = PanelNode;

/** Flat tree shape shared with @goofs/protocol and the harness compiler. */
export interface PanelTree {
  readonly rootId: string;
  readonly nodes: readonly PanelNode[];
}

/** Allowed props per node kind. The host validates the compiled tree against this list. */
export const PANEL_NODE_PROPS: Readonly<Record<PanelNodeKind, readonly string[]>> = {
  "ui.screen": ["width", "height", "background", "padding", "gap"],
  "ui.row": ["gap", "align", "justify", "wrap", "padding"],
  "ui.column": ["gap", "align", "justify", "wrap", "padding"],
  "ui.stack": ["gap", "align", "justify", "wrap", "padding", "background", "radius", "border"],
  "ui.card": ["padding", "radius", "background", "border", "shadow", "accentBar", "title", "subtitle"],
  "ui.text": ["content", "size", "weight", "color", "align", "maxLines", "uppercase"],
  "ui.stat": ["label", "value", "delta", "suffix", "tone", "size"],
  "ui.button": ["label", "icon", "disabled", "tone", "action"],
  "ui.toggle": ["label", "checked", "disabled", "action"],
  "ui.slider": ["label", "min", "max", "step", "value", "disabled", "action"],
  "ui.select": ["label", "options", "value", "disabled", "action"],
  "ui.input": ["label", "placeholder", "value", "maxLength", "disabled", "action"],
  "ui.badge": ["label", "tone", "size"],
  "ui.divider": ["orientation", "inset", "color", "thickness"],
  "ui.spacer": ["size", "grow"],
  "ui.scroll": ["height", "padding", "background"],
  "ui.tabs": ["tabs", "active", "action"],
  "ui.list": ["items", "dense", "empty", "maxItems"],
};

export function isStateBinding(value: unknown): value is StateBinding {
  return typeof value === "object" && value !== null && typeof (value as StateBinding).$bind === "string";
}

export function isActionBinding(value: unknown): value is ActionBinding {
  return typeof value === "object" && value !== null && typeof (value as ActionBinding).$action === "string";
}

/** Identity helper: it fixes the flat shape of the compiled panel tree. */
export function definePanel(tree: PanelTree): PanelTree {
  return tree;
}

export interface PanelElementProps {
  readonly children?: ReactNode;
  readonly bind?: string;
  readonly action?: string;
  readonly [key: string]: unknown;
}

export type PanelComponent = (props: PanelElementProps) => ReactNode;

const element = (() => null) as PanelComponent;

/** Authoring namespace: panel.tsx writes literal JSX elements whose tags the harness lowers. */
export const ui: Readonly<Record<string, PanelComponent>> = {
  screen: element,
  row: element,
  column: element,
  stack: element,
  card: element,
  text: element,
  stat: element,
  button: element,
  toggle: element,
  slider: element,
  select: element,
  input: element,
  badge: element,
  divider: element,
  spacer: element,
  scroll: element,
  tabs: element,
  list: element,
};
