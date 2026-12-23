import { lstatSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";

import { collectModuleConsts, evaluateJson, getDefaultExport, parseSource, positionOf } from "./ast";
import { isJsonObject, type JsonValue } from "./canonical";
import { diagnostic, type Diagnostic } from "./diagnostics";
import { normalizeText, readText } from "./paths";

import {
  PANEL_ALIASES,
  PANEL_CAPITALIZED_ALIASES,
  PANEL_NODE_KINDS,
  PANEL_NODE_PROPS,
  PANEL_REQUIRED_PROPS,
} from "./metadata.generated";

export { PANEL_ALIASES, PANEL_CAPITALIZED_ALIASES, PANEL_NODE_KINDS };

export type PanelKind = (typeof PANEL_NODE_KINDS)[number];

const ALLOWED_PROPS: Record<PanelKind, readonly string[]> = PANEL_NODE_PROPS;
const REQUIRED_PROPS: Partial<Record<PanelKind, readonly string[]>> = PANEL_REQUIRED_PROPS;

export const MAX_PANEL_NODES = 256;
export const MAX_PANEL_DEPTH = 16;
export const MAX_PANEL_CHILDREN = 64;
export const MAX_PANEL_PROPS = 24;
export const MAX_PANEL_STRING = 1024;
export const MAX_PANEL_IMAGE_BYTES = 8 * 1024 * 1024;

const STATE_PATH_PATTERN = /^state\.[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;
const ACTION_PATH_PATTERN = /^action\.[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;
const IMAGE_ALIAS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".svg"]);

/** Whether a literal panel image prop names a safe bundled alias. */
export function validPanelImageAlias(value: string): boolean {
  return IMAGE_ALIAS_PATTERN.test(value) && !value.includes("..");
}

/** Bundled image aliases from the fixed assets directory; no paths or URLs are authored. */
export function panelImageAliases(root: string): Set<string> {
  const aliases = new Set<string>();
  const ambiguous = new Set<string>();
  const assets = join(root, "assets");
  try {
    const meta = lstatSync(assets);
    if (meta.isSymbolicLink() || !meta.isDirectory()) return aliases;
  } catch {
    return aliases;
  }
  const stack: Array<{ dir: string; depth: number }> = [{ dir: assets, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(current.dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (current.depth < 8) stack.push({ dir: full, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      const dot = entry.name.lastIndexOf(".");
      if (dot <= 0) continue;
      const extension = entry.name.slice(dot).toLowerCase();
      if (!IMAGE_EXTENSIONS.has(extension)) continue;
      let size = 0;
      try {
        size = lstatSync(full).size;
      } catch {
        continue;
      }
      if (size <= 0 || size > MAX_PANEL_IMAGE_BYTES) continue;
      const stem = entry.name.slice(0, dot);
      for (const alias of [entry.name, stem]) {
        if (!validPanelImageAlias(alias)) continue;
        if (aliases.has(alias)) ambiguous.add(alias);
        aliases.add(alias);
      }
    }
  }
  for (const alias of ambiguous) aliases.delete(alias);
  return aliases;
}

export interface CompilePanelOptions {
  imageAliases?: ReadonlySet<string>;
}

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

interface Component {
  params: string[];
  body: ts.JsxElement | ts.JsxSelfClosingElement;
}

export function panelComponents(sf: ts.SourceFile): Map<string, Component> {
  const components = new Map<string, Component>();
  for (const fn of sf.statements) {
    if (!ts.isFunctionDeclaration(fn) || !fn.name || !/^[A-Z]/.test(fn.name.text) ||
        !fn.body || fn.body.statements.length !== 1 || fn.asteriskToken ||
        fn.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword || m.kind === ts.SyntaxKind.AsyncKeyword)) continue;
    const statement = fn.body.statements[0];
    if (!statement || !ts.isReturnStatement(statement) || !statement.expression) continue;
    const body = ts.isParenthesizedExpression(statement.expression) ? statement.expression.expression : statement.expression;
    if (!ts.isJsxElement(body) && !ts.isJsxSelfClosingElement(body)) continue;
    const param = fn.parameters[0];
    const params: string[] = [];
    if (param) {
      if (fn.parameters.length !== 1 || param.initializer || param.dotDotDotToken || !ts.isObjectBindingPattern(param.name)) continue;
      for (const entry of param.name.elements) {
        if (!ts.isIdentifier(entry.name) || entry.propertyName || entry.initializer || entry.dotDotDotToken) break;
        params.push(entry.name.text);
      }
      if (params.length !== param.name.elements.length || params.length > MAX_PANEL_PROPS) continue;
    }
    components.set(fn.name.text, { params, body });
  }
  return components;
}

function expandComponent(
  name: string, component: Component, element: ts.JsxOpeningLikeElement,
  children: readonly ts.JsxChild[], context: CompileContext, depth: number,
): string | undefined {
  const fail = (message: string) => {
    context.diagnostics.push(diagnostic("panel_component", name + ": " + message, {
      path: context.path, ...positionOf(element),
    }));
    return undefined;
  };
  if (context.stack.includes(name)) return fail("recursive component");
  if (context.stack.length >= MAX_PANEL_DEPTH) return fail("component nesting limit reached");
  if (children.some(child => !ts.isJsxText(child) || child.text.trim())) return fail("pass props only");
  const args = new Map<string, JsonValue>();
  for (const attr of element.attributes.properties) {
    if (!ts.isJsxAttribute(attr)) return fail("use named props");
    const key = attr.name.getText();
    if (!component.params.includes(key) || args.has(key)) return fail("unexpected prop " + key);
    const { value } = attributeValue(attr, context);
    if (value === undefined) return fail("use a static value for " + key);
    args.set(key, value);
  }
  for (const key of component.params) if (!args.has(key)) return fail("missing prop " + key);
  const local = { ...context, args, stack: [...context.stack, name] };
  const body = component.body;
  return ts.isJsxElement(body)
    ? lowerElement(body.openingElement, body.children, local, depth)
    : lowerElement(body, [], local, depth);
}
interface CompileContext {
  components: Map<string, Component>;
  args: Map<string, JsonValue>;
  stack: string[];
  budget: { remaining: number; nodes: number };
  copies: number;
  path: string;
  nodes: PanelNode[];
  diagnostics: Diagnostic[];
  binds: Set<string>;
  actions: Set<string>;
  consts: Map<string, ts.Expression>;
  imageAliases?: ReadonlySet<string>;
}

function kindOf(tagName: ts.JsxTagNameExpression): PanelKind | undefined {
  if (ts.isIdentifier(tagName)) {
    const direct = PANEL_CAPITALIZED_ALIASES[tagName.text];
    if (typeof direct === "string") return direct;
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
    return typeof alias === "string" ? alias : undefined;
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
  if (ts.isIdentifier(unwrapped) && context.args.has(unwrapped.text)) {
    return { value: context.args.get(unwrapped.text)! };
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
  // Bound expansion work even when invalid branches never emit a node.
  if (--context.budget.remaining < 0) {
    if (context.budget.remaining === -1) context.diagnostics.push(diagnostic("panel_size", "panel expansion limit reached", { path: context.path }));
    return undefined;
  }
  if (ts.isIdentifier(element.tagName)) {
    const name = element.tagName.text;
    const component = context.components.get(name);
    if (component) return expandComponent(name, component, element, children, context, depth);
  }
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
  if (depth >= MAX_PANEL_DEPTH) {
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
      else context.diagnostics.push(diagnostic("panel_node_id", "use a static text ID", { path: context.path }));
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
    if ((name === "bind" || name === "repeat") && typeof value === "string") value = { $bind: value } as unknown as JsonValue;
    if (name === "action" && typeof value === "string") value = { $action: value } as unknown as JsonValue;

    const descriptor = descriptorOf(value);
    if ((name === "action") !== (descriptor?.action !== undefined)) {
      context.diagnostics.push(diagnostic("panel_action_path", "use a fixed action ID on the action prop", { path: context.path }));
      continue;
    }
    if (descriptor?.bind !== undefined) {
      const rowPath = context.copies && descriptor.bind.startsWith("item.");
      if (descriptor.bind.length > 128 || !STATE_PATH_PATTERN.test(rowPath ? "state." + descriptor.bind.slice(5) : descriptor.bind)) {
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
      if (descriptor.action.length > 128 || !ACTION_PATH_PATTERN.test(descriptor.action)) {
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
    if (name === "image") {
      if (typeof value !== "string" || !validPanelImageAlias(value)) {
        context.diagnostics.push(
          diagnostic("panel_image_alias", "image must be a literal bundled image alias, without URLs or paths", {
            path: context.path,
            expected: "bundled alias under assets/",
          }),
        );
        continue;
      }
      if (context.imageAliases && !context.imageAliases.has(value)) {
        context.diagnostics.push(
          diagnostic("panel_image_alias", "image alias must identify exactly one bundled image: " + value, {
            path: context.path,
            expected: "bundled image under assets/",
          }),
        );
        continue;
      }
    }
    if (typeof value === "string" && Array.from(value).length > MAX_PANEL_STRING) {
      context.diagnostics.push(
        diagnostic("panel_prop_size", "prop '" + name + "' is longer than " + MAX_PANEL_STRING + " characters", {
          path: context.path,
          expected: "<= " + MAX_PANEL_STRING,
        }),
      );
      continue;
    }
    if ((name === "visible" || name === "disabled") && typeof value !== "boolean" && !descriptor?.bind) {
      context.diagnostics.push(diagnostic("panel_condition", name + " requires a boolean or binding", { path: context.path }));
    }
    props[name] = value;
  }

  if (context.copies && ["ui.toggle", "ui.input", "ui.select", "ui.slider", "ui.tabs"].includes(kind)) {
    context.diagnostics.push(diagnostic("panel_item_control", "use buttons with stable item IDs inside a repeated row", { path: context.path }));
  }
  context.budget.nodes += context.copies || 1;
  if (context.budget.nodes > MAX_PANEL_NODES) {
    context.diagnostics.push(diagnostic("panel_size", "expanded panel exceeds 256 nodes", { path: context.path }));
    return undefined;
  }
  if (props.repeat !== undefined) {
    const max = props.maxItems;
    if (context.copies || !descriptorOf(props.repeat)?.bind?.startsWith("state.") ||
        typeof max !== "number" || !Number.isInteger(max) || max < 1 || max > 64 ||
        props.items !== undefined || props.bind !== undefined) {
      context.diagnostics.push(diagnostic("panel_repeat", "use a single state array and maxItems={1..64} per non-nested repeat", { path: context.path }));
      return undefined;
    }
    context = { ...context, copies: max };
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
  if (Array.from(text).length > MAX_PANEL_STRING) context.diagnostics.push(diagnostic("panel_prop_size", "text child too long", { path: context.path }));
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

  for (const child of children) {
    if (context.budget.remaining < 0) break;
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
        if (context.budget.remaining < 0) break;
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

  if (node.children.length > MAX_PANEL_CHILDREN) {
    context.diagnostics.push(diagnostic("panel_children_size", "panel node has more than " + MAX_PANEL_CHILDREN + " children", { path: context.path }));
  }
  if (props.repeat && !node.children.length) context.diagnostics.push(diagnostic("panel_repeat", "repeat needs a row template", { path: context.path }));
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
  options: CompilePanelOptions = {},
): CompilePanelResult {
  const diagnostics: Diagnostic[] = [];
  const context: CompileContext = {
    path: filePath,
    nodes: [],
    diagnostics,
    binds: new Set<string>(),
    actions: new Set<string>(),
    consts: collectModuleConsts(sf),
    components: panelComponents(sf),
    args: new Map(),
    stack: [],
    budget: { remaining: MAX_PANEL_NODES * 4, nodes: 0 },
    copies: 0,
    imageAliases: options.imageAliases,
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

export function compilePanelFile(filePath: string, rootDir?: string): CompilePanelResult {
  const text = normalizeText(readText(filePath));
  const sf = parseSource(filePath, text, "tsx");
  return compilePanelSource(sf, filePath, {
    imageAliases: panelImageAliases(rootDir ?? dirname(filePath)),
  });
}
