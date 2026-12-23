import type { ReactNode } from "react";
import type { JsonValue } from "./json.js";

export type { PanelNodeKind } from "./metadata.generated.js";
import type { PanelNodeKind } from "./metadata.generated.js";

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

export { PANEL_NODE_KINDS, PANEL_NODE_PROPS } from "./metadata.generated.js";
import { PANEL_NODE_KINDS } from "./metadata.generated.js";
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
export const ui: Readonly<Record<string, PanelComponent>> = Object.freeze(
  Object.fromEntries(PANEL_NODE_KINDS.map((kind) => [kind.slice(3), element])),
);
