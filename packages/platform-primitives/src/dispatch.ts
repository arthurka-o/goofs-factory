import type { Unsubscribe } from "@goofs/goof-sdk";
import { abiCapabilityToken, type AbiFunction, type Integration } from "@goofs/goof-sdk/abi";

/**
 * The one way the platform reaches an integration.
 *
 * An integration publishes an ABI — a table of the functions it exposes, keyed by
 * the dotted path each one has inside the namespace a goof sees — and answers by name. This
 * reads that table once and builds the object a goof is handed, so the platform above it
 * holds no per-integration code: a new integration is a new package with a new ABI, not a
 * new branch here.
 *
 * What it refuses to know: what any integration *is*. No id is special, no function name is
 * recognised, and the only things it reads are the ABI and the four methods of the
 * `Integration` it is handed. The capability a call is charged to comes out of the ABI, so
 * the integration declares what its own functions cost.
 */
export interface IntegrationHooks {
  /** Charges a capability token to the bundle's declaration, warning once when undeclared. */
  useCapability: (token: string) => void;
  /**
   * Wraps a callback the goof wrote and the platform calls, so a handler that throws is
   * contained. `createGoofContext` already has one; it is passed in rather than duplicated.
   */
  guard: <TArgs extends unknown[]>(
    what: string,
    handler: (...args: TArgs) => unknown
  ) => (...args: TArgs) => void;
}

export interface IntegrationNamespace {
  /** The nested object a goof sees, built from the ABI's dotted function names. */
  namespace: unknown;
  dispose(): void;
}

/**
 * One node of the tree the ABI's dotted names describe.
 *
 * A node is a **leaf** when a function is installed at it and a **branch** when other
 * names sit below it. A node that is both is a broken table, and building the tree is
 * where that is caught.
 */
interface AbiNode {
  /** The dotted path of the function installed here, when this node is a leaf. */
  leaf?: string;
  /** The method installed at the leaf, kept beside its path so the two cannot disagree. */
  method?: unknown;
  /** The nodes below this one, when this node is a branch. */
  children: Map<string, AbiNode>;
}

/**
 * Builds the namespace an integration's ABI describes.
 *
 * The ABI is walked once, here, at construction: every function becomes a method on the
 * namespace, and a malformed table is a failure of this call rather than of the first goof
 * that happens to reach the broken function.
 */
export function createIntegrationNamespace(
  integration: Integration,
  hooks: IntegrationHooks
): IntegrationNamespace {
  const abi = integration.abi;
  const unsubscribes: Unsubscribe[] = [];
  const root: AbiNode = { children: new Map() };

  /**
   * The method one ABI function becomes. Every kind charges the capability token before it
   * delegates, so the charge lands even when the call behind it fails.
   */
  const buildMethod = (name: string, fn: AbiFunction, token: string): unknown => {
    // Widened, so the default branch below is reachable: the kind is data in a table, and a
    // table can carry a kind this dispatcher does not implement.
    const kind: string = fn.kind;

    switch (kind) {
      case "get":
        return (): unknown => {
          hooks.useCapability(token);
          return integration.get(name);
        };

      case "call":
        return async (args?: Record<string, unknown>): Promise<unknown> => {
          hooks.useCapability(token);
          return integration.call(name, args);
        };

      case "subscribe":
        return (handler: (payload: unknown) => void): Unsubscribe => {
          hooks.useCapability(token);
          const guarded = hooks.guard(`The handler for ${abi.id}.${name}`, handler);
          const off = integration.subscribe(name, guarded);
          unsubscribes.push(off);
          return off;
        };

      default:
        throw new Error(`${abi.id}.${name}: unknown kind "${kind}"`);
    }
  };

  for (const [name, fn] of Object.entries(abi.functions)) {
    const segments = name.split(".");
    const token = abiCapabilityToken(abi, name, fn);
    const method = buildMethod(name, fn, token);

    let parent = root;
    for (const segment of segments.slice(0, -1)) {
      let child = parent.children.get(segment);
      if (!child) {
        child = { children: new Map() };
        parent.children.set(segment, child);
      }
      // A function already sits here, so the name is wanted as both a callable and a
      // container.
      if (child.leaf !== undefined) {
        throw new Error(`${abi.id}: "${child.leaf}" is both a function and a namespace`);
      }
      parent = child;
    }

    const last = segments[segments.length - 1];
    let leaf = parent.children.get(last);
    if (!leaf) {
      leaf = { children: new Map() };
      parent.children.set(last, leaf);
    }
    // A namespace already sits here: the same path was wanted as a callable and as a
    // container.
    if (leaf.children.size > 0) {
      throw new Error(`${abi.id}: "${name}" is both a function and a namespace`);
    }
    leaf.leaf = name;
    leaf.method = method;
  }

  /** Turns the tree into the plain nested object a goof is handed. */
  const materialize = (node: AbiNode): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [segment, child] of node.children) {
      // Defined rather than assigned: assigning a `__proto__` key into a plain object replaces
      // the prototype instead of adding an own property, and the method silently disappears.
      Object.defineProperty(out, segment, {
        value: child.leaf !== undefined ? child.method : materialize(child),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  };

  const namespace = materialize(root);

  let disposed = false;

  return {
    namespace,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const unsubscribe of unsubscribes) unsubscribe();
      unsubscribes.length = 0;
      integration.dispose();
    },
  };
}
