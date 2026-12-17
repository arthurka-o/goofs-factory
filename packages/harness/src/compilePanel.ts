import ts from "typescript";

import { collectModuleConsts, evaluateJson, getDefaultExport, parseSource, positionOf } from "./ast";
import { isJsonObject, type JsonValue } from "./canonical";
import { diagnostic, type Diagnostic } from "./diagnostics";
import { normalizeText, readText } from "./paths";

export const PANEL_NODE_KINDS = [
  "ui.screen",
  "ui.row",
  "ui.column",
  "ui.stack",
  "ui.card",
  "ui.text",
  "ui.stat",
  "ui.button",
  "ui.toggle",
  "ui.slider",
  "ui.select",
  "ui.input",
  "ui.badge",
  "ui.divider",
  "ui.spacer",
  "ui.scroll",
  "ui.tabs",
  "ui.list",
] as const;

export type PanelKind = (typeof PANEL_NODE_KINDS)[number];

export const PANEL_ALIASES: Record<string, PanelKind> = {
  screen: "ui.screen",
  row: "ui.row",
  column: "ui.column",
  stack: "ui.stack",
  card: "ui.card",
  text: "ui.text",
  stat: "ui.stat",
  button: "ui.button",
  toggle: "ui.toggle",
  slider: "ui.slider",
  select: "ui.select",
  input: "ui.input",
  badge: "ui.badge",
  divider: "ui.divider",
  spacer: "ui.spacer",
  scroll: "ui.scroll",
  tabs: "ui.tabs",
  list: "ui.list",
};

export const PANEL_CAPITALIZED_ALIASES: Record<string, PanelKind> = {
  Screen: "ui.screen",
  Row: "ui.row",
  Column: "ui.column",
  Stack: "ui.stack",
  Card: "ui.card",
  Text: "ui.text",
  Stat: "ui.stat",
  Button: "ui.button",
  Toggle: "ui.toggle",
  Slider: "ui.slider",
  Select: "ui.select",
  Input: "ui.input",
  Badge: "ui.badge",
  Divider: "ui.divider",
  Spacer: "ui.spacer",
  Scroll: "ui.scroll",
  Tabs: "ui.tabs",
  List: "ui.list",
};

const ALLOWED_PROPS: Record<PanelKind, string[]> = {
  "ui.screen": ["id", "title", "padding"],
  "ui.row": ["id", "gap", "align", "justify", "wrap"],
  "ui.column": ["id", "gap", "align", "justify"],
  "ui.stack": ["id", "gap", "align", "direction"],
  "ui.card": ["id", "title", "subtitle", "tone"],
  "ui.text": ["id", "value", "bind", "tone", "size"],
  "ui.stat": ["id", "label", "value", "bind", "unit", "tone"],
  "ui.button": ["id", "label", "action", "variant", "tone"],
  "ui.toggle": ["id", "label", "bind", "value", "tone", "action"],
  "ui.slider": ["id", "label", "bind", "min", "max", "step", "action"],
  "ui.select": ["id", "label", "bind", "options", "action"],
  "ui.input": ["id", "label", "bind", "placeholder", "value", "action"],
  "ui.badge": ["id", "label", "value", "bind", "tone"],
  "ui.divider": ["id", "orientation"],
  "ui.spacer": ["id", "size"],
  "ui.scroll": ["id", "height"],
  "ui.tabs": ["id", "tabs", "bind"],
  "ui.list": ["id", "items", "label", "bind"],
};

const REQUIRED_PROPS: Partial<Record<PanelKind, string[]>> = {
  "ui.stat": ["label"],
  "ui.button": ["label", "action"],
};

export const MAX_PANEL_NODES = 256;
export const MAX_PANEL_DEPTH = 16;
export const MAX_PANEL_CHILDREN = 64;
export const MAX_PANEL_PROPS = 24;
export const MAX_PANEL_STRING = 4096;

const STATE_PATH_PATTERN = /^state\.[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;
const ACTION_PATH_PATTERN = /^action\.[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;

export interface PanelNode {
  id: string;
  kind: PanelKind;
  props: Record<string, JsonValue>;
  children: string[];
}

export interface PanelTree {
  rootId: string;
  nodes: PanelNode[];
}

export interface PanelCapabilities {
  binds: string[];
  actions: string[];
}

export interface CompilePanelResult {
  tree: PanelTree | null;
  capabilities: PanelCapabilities;
  diagnostics: Diagnostic[];
}

interface CompileContext {
  path: string;
  nodes: PanelNode[];
  diagnostics: Diagnostic[];
  binds: Set<string>;
  actions: Set<string>;
  consts: Map<string, ts.Expression>;
}

function kindOf(tagName: ts.JsxTagNameExpression): PanelKind | undefined {
  if (ts.isIdentifier(tagName)) {
    const direct = PANEL_CAPITALIZED_ALIASES[tagName.text];
    if (direct) return direct;
    if (tagName.text.startsWith("ui.")) {
      const alias = PANEL_ALIASES[tagName.text.slice(3)];
      if (alias) return alias;
    }
    return undefined;
  }
  if (ts.isPropertyAccessExpression(tagName)) {
    const object = tagName.expression.getText();
    if (object !== "ui") return undefined;
    const alias = PANEL_ALIASES[tagName.name.text];
    return alias;
  }
  return undefined;
}

function descriptorOf(value: JsonValue): { bind?: string; action?: string } | undefined {
  if (!isJsonObject(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 1) return undefined;
  const key = keys[0] as string;
  const inner = value[key];
  if (typeof inner !== "string") return undefined;
  if (key === "$bind") return { bind: inner };
  if (key === "$action") return { action: inner };
  return undefined;
}

function attributeValue(
  attribute: ts.JsxAttribute,
  context: CompileContext,
): { value?: JsonValue; unsupported?: boolean } {
  const initializer = attribute.initializer;
  if (!initializer) return { value: true };
  if (ts.isStringLiteral(initializer)) return { value: initializer.text };
  if (!ts.isJsxExpression(initializer)) return { unsupported: true };
  const expression = initializer.expression;
  if (!expression) return { value: true };

  const unwrapped = ts.isParenthesizedExpression(expression) ? expression.expression : expression;
  if (ts.isObjectLiteralExpression(unwrapped)) {
    const keys = unwrapped.properties.map((property) =>
      ts.isPropertyAssignment(property) ? property.name.getText() : "",
    );
    if (keys.length === 1 && (keys[0] === "$bind" || keys[0] === "$action")) {
      const literal = evaluateJson(unwrapped, { consts: context.consts, depth: 0 });
      if (literal !== undefined) return { value: literal };
      return { unsupported: true };
    }
  }

  const literal = evaluateJson(unwrapped, { consts: context.consts, depth: 0 });
  if (literal !== undefined) return { value: literal };
  return { unsupported: true };
}

function collectTextChildren(children: readonly ts.JsxChild[]): string {
  let out = "";
  for (const child of children) {
    if (ts.isJsxText(child)) out += child.text;
  }
  return out.trim();
}

function lowerElement(
  element: ts.JsxOpeningLikeElement,
  children: readonly ts.JsxChild[],
  context: CompileContext,
  depth: number,
): string | undefined {
  const kind = kindOf(element.tagName);
  if (!kind) {
    const position = positionOf(element.tagName);
    context.diagnostics.push(
      diagnostic("panel_unknown_component", "unsupported panel component: " + element.tagName.getText(), {
        path: context.path,
        line: position.line,
        column: position.column,
        expected: "ui." + Object.keys(PANEL_ALIASES).sort().join(", ui."),
      }),
    );
    return undefined;
  }
  if (depth > MAX_PANEL_DEPTH) {
    context.diagnostics.push(
      diagnostic("panel_depth", "panel tree is nested deeper than " + MAX_PANEL_DEPTH, {
        path: context.path,
        expected: "<= " + MAX_PANEL_DEPTH,
      }),
    );
    return undefined;
  }
  if (context.nodes.length >= MAX_PANEL_NODES) {
    context.diagnostics.push(
      diagnostic("panel_size", "panel tree has more than " + MAX_PANEL_NODES + " nodes", {
        path: context.path,
        expected: "<= " + MAX_PANEL_NODES,
      }),
    );
    return undefined;
  }

  const props: Record<string, JsonValue> = {};
  let explicitId: string | undefined;

  for (const attribute of element.attributes.properties) {
    if (!ts.isJsxAttribute(attribute)) {
      context.diagnostics.push(
        diagnostic("panel_spread_props", "spread attributes cannot be lowered statically", { path: context.path }),
      );
      continue;
    }
    const name = attribute.name.getText();
    if (name === "key") continue;
    if (name === "id") {
      const resolved = attributeValue(attribute, context);
      if (typeof resolved.value === "string") explicitId = resolved.value;
      continue;
    }
    if (!ALLOWED_PROPS[kind].includes(name)) {
      context.diagnostics.push(
        diagnostic("panel_unknown_prop", kind + " does not accept the prop '" + name + "'", {
          path: context.path,
          expected: ALLOWED_PROPS[kind].join(", "),
        }),
      );
      continue;
    }
    const resolved = attributeValue(attribute, context);
    if (resolved.unsupported || resolved.value === undefined) {
      const position = positionOf(attribute);
      context.diagnostics.push(
        diagnostic("panel_unsupported_prop", "prop '" + name + "' must be a literal or a $bind/$action descriptor", {
          path: context.path,
          line: position.line,
          column: position.column,
          expected: "literal | { $bind: 'state.x' } | { $action: 'action.id' }",
        }),
      );
      continue;
    }
    let value = resolved.value;
    if (name === "bind" && typeof value === "string") value = { $bind: value } as unknown as JsonValue;
    if (name === "action" && typeof value === "string") value = { $action: value } as unknown as JsonValue;

    const descriptor = descriptorOf(value);
    if (descriptor?.bind !== undefined) {
      if (!STATE_PATH_PATTERN.test(descriptor.bind)) {
        context.diagnostics.push(
          diagnostic("panel_bind_path", "bind path must start with 'state.': " + descriptor.bind, {
            path: context.path,
            expected: STATE_PATH_PATTERN.source,
          }),
        );
        continue;
      }
      context.binds.add(descriptor.bind);
    }
    if (descriptor?.action !== undefined) {
      if (!ACTION_PATH_PATTERN.test(descriptor.action)) {
        context.diagnostics.push(
          diagnostic("panel_action_path", "action id must start with 'action.': " + descriptor.action, {
            path: context.path,
            expected: ACTION_PATH_PATTERN.source,
          }),
        );
        continue;
      }
      context.actions.add(descriptor.action);
    }
    if (typeof value === "string" && value.length > MAX_PANEL_STRING) {
      context.diagnostics.push(
        diagnostic("panel_prop_size", "prop '" + name + "' is longer than " + MAX_PANEL_STRING + " characters", {
          path: context.path,
          expected: "<= " + MAX_PANEL_STRING,
        }),
      );
      continue;
    }
    props[name] = value;
  }

  const id = explicitId ?? "n" + String(context.nodes.length + 1);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    context.diagnostics.push(
      diagnostic("panel_node_id", "panel node id must match [A-Za-z0-9_-]{1,64}", {
        path: context.path,
        expected: "[A-Za-z0-9_-]{1,64}",
      }),
    );
  }

  const node: PanelNode = { id, kind, props, children: [] };
  context.nodes.push(node);

  for (const required of REQUIRED_PROPS[kind] ?? []) {
    if (props[required] === undefined) {
      context.diagnostics.push(
        diagnostic("panel_required_prop", kind + " requires the prop '" + required + "'", {
          path: context.path,
          expected: required,
        }),
      );
    }
  }

  const text = collectTextChildren(children);
  if (text.length > 0) {
    if (kind === "ui.text" && props["value"] === undefined) {
      props["value"] = text;
    } else {
      context.diagnostics.push(
        diagnostic("panel_text_child", kind + " does not accept text children", {
          path: context.path,
          expected: "props",
        }),
      );
    }
  }

  const childCount = children.filter(
    (child) => ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child) || ts.isJsxFragment(child),
  ).length;
  if (childCount > MAX_PANEL_CHILDREN) {
    context.diagnostics.push(
      diagnostic("panel_children_size", "panel node has more than " + MAX_PANEL_CHILDREN + " children", {
        path: context.path,
        expected: "<= " + MAX_PANEL_CHILDREN,
      }),
    );
  }

  for (const child of children) {
    if (ts.isJsxElement(child)) {
      const childId = lowerElement(child.openingElement, child.children, context, depth + 1);
      if (childId) node.children.push(childId);
      continue;
    }
    if (ts.isJsxSelfClosingElement(child)) {
      const childId = lowerElement(child, [], context, depth + 1);
      if (childId) node.children.push(childId);
      continue;
    }
    if (ts.isJsxFragment(child)) {
      for (const fragmentChild of child.children) {
        if (ts.isJsxElement(fragmentChild)) {
          const childId = lowerElement(fragmentChild.openingElement, fragmentChild.children, context, depth + 1);
          if (childId) node.children.push(childId);
          continue;
        }
        if (ts.isJsxSelfClosingElement(fragmentChild)) {
          const childId = lowerElement(fragmentChild, [], context, depth + 1);
          if (childId) node.children.push(childId);
          continue;
        }
        if (ts.isJsxText(fragmentChild)) {
          const fragmentText = fragmentChild.text.trim();
          if (fragmentText.length > 0) {
            context.diagnostics.push(
              diagnostic("panel_text_child", "panel fragments may not contain text", { path: context.path }),
            );
          }
          continue;
        }
        context.diagnostics.push(
          diagnostic("panel_dynamic_child", "fragment children must be static elements", { path: context.path }),
        );
      }
      continue;
    }
    if (ts.isJsxExpression(child)) {
      const expression = child.expression;
      if (expression && ts.isJsxElement(expression)) {
        const childId = lowerElement(expression.openingElement, expression.children, context, depth + 1);
        if (childId) node.children.push(childId);
        continue;
      }
      if (expression && ts.isJsxSelfClosingElement(expression)) {
        const childId = lowerElement(expression, [], context, depth + 1);
        if (childId) node.children.push(childId);
        continue;
      }
      const position = positionOf(child);
      context.diagnostics.push(
        diagnostic("panel_dynamic_child", "conditional or expression children cannot be lowered statically", {
          path: context.path,
          line: position.line,
          column: position.column,
          expected: "static elements",
        }),
      );
      continue;
    }
    if (ts.isJsxText(child)) continue;
  }

  return id;
}

function returnedJsx(
  fn: ts.FunctionLikeDeclaration,
): ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment | undefined {
  const body = fn.body;
  if (!body) return undefined;
  if (!ts.isBlock(body)) {
    const expression = ts.isParenthesizedExpression(body) ? body.expression : body;
    if (ts.isJsxElement(expression) || ts.isJsxSelfClosingElement(expression) || ts.isJsxFragment(expression)) {
      return expression;
    }
    return undefined;
  }
  const returns: ts.ReturnStatement[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node)) returns.push(node);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  if (returns.length !== 1) return undefined;
  const expression = returns[0]?.expression;
  if (!expression) return undefined;
  const unwrapped = ts.isParenthesizedExpression(expression) ? expression.expression : expression;
  if (ts.isJsxElement(unwrapped) || ts.isJsxSelfClosingElement(unwrapped) || ts.isJsxFragment(unwrapped)) {
    return unwrapped;
  }
  return undefined;
}

export function compilePanelSource(
  sf: ts.SourceFile,
  filePath: string,
): CompilePanelResult {
  const diagnostics: Diagnostic[] = [];
  const context: CompileContext = {
    path: filePath,
    nodes: [],
    diagnostics,
    binds: new Set<string>(),
    actions: new Set<string>(),
    consts: collectModuleConsts(sf),
  };

  const exported = getDefaultExport(sf);
  if (!exported) {
    diagnostics.push(
      diagnostic("panel_export_missing", "panel.tsx must have a default export", {
        path: filePath,
        expected: "export default function Panel() { return <ui.screen>...</ui.screen>; }",
      }),
    );
    return { tree: null, capabilities: { binds: [], actions: [] }, diagnostics };
  }

  let jsx: ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment | undefined;
  if (exported.fn) jsx = returnedJsx(exported.fn);
  else if (exported.expression) {
    const expression = exported.expression;
    if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) jsx = returnedJsx(expression);
    else if (ts.isJsxElement(expression) || ts.isJsxSelfClosingElement(expression) || ts.isJsxFragment(expression)) {
      jsx = expression;
    }
  }

  if (!jsx) {
    diagnostics.push(
      diagnostic("panel_export_shape", "panel.tsx must return a single static ui.* tree", {
        path: filePath,
        expected: "return (<ui.screen>...</ui.screen>);",
      }),
    );
    return { tree: null, capabilities: { binds: [], actions: [] }, diagnostics };
  }

  let rootId: string | undefined;
  if (ts.isJsxFragment(jsx)) {
    diagnostics.push(
      diagnostic("panel_root", "panel root must be a ui.* element, not a fragment", {
        path: filePath,
        expected: "ui.screen",
      }),
    );
  } else if (ts.isJsxElement(jsx)) {
    rootId = lowerElement(jsx.openingElement, jsx.children, context, 0);
  } else {
    rootId = lowerElement(jsx, [], context, 0);
  }

  if (rootId) {
    const ids = new Set(context.nodes.map((node) => node.id));
    if (ids.size !== context.nodes.length) {
      diagnostics.push(diagnostic("panel_duplicate_id", "panel node ids must be unique", { path: filePath }));
    }
    for (const node of context.nodes) {
      for (const child of node.children) {
        if (!ids.has(child)) {
          diagnostics.push(diagnostic("panel_child_ref", "panel child reference is dangling: " + child, { path: filePath }));
        }
      }
    }
  }

  const tree: PanelTree | null = rootId ? { rootId, nodes: context.nodes } : null;
  const capabilities: PanelCapabilities = {
    binds: Array.from(context.binds).sort(),
    actions: Array.from(context.actions).sort(),
  };
  return { tree, capabilities, diagnostics };
}

export function compilePanelFile(filePath: string): CompilePanelResult {
  const text = normalizeText(readText(filePath));
  const sf = parseSource(filePath, text, "tsx");
  return compilePanelSource(sf, filePath);
}
