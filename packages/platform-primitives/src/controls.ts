import {
  defaultValueOf,
  isPolledControl,
  isValuedKind,
  type ControlDescriptor,
  type ControlValue,
  type Unsubscribe,
} from "@goofs/goof-sdk";

export interface ControlRegistryDeps {
  /** Values restored from the instance row — this is also how per-instance config arrives. */
  restoredValues: Record<string, ControlValue>;
  onDeclare: (list: ControlDescriptor[]) => void;
  onValueChange: (values: Record<string, ControlValue>) => void;
}

/**
 * The published-controls surface. The platform never enumerates a goof's controls in its own
 * types: ids are free-form strings, the list is whatever the goof last declared, and the
 * wire format is `{ controlId, value }`.
 */
export class ControlRegistry {
  private descriptors: ControlDescriptor[] = [];
  private values: Record<string, ControlValue>;
  private exact = new Map<string, Set<(value: ControlValue) => void>>();
  private prefixes = new Map<
    string,
    Set<(id: string, value: ControlValue) => void>
  >();

  constructor(private readonly deps: ControlRegistryDeps) {
    this.values = { ...deps.restoredValues };
  }

  declare(list: ControlDescriptor[]): void {
    this.descriptors = list;

    // A newly declared valued control that the streamer has never set falls back to its
    // declared default, so `controls.value(id)` is meaningful from the first tick.
    let seededAny = false;
    for (const descriptor of list) {
      if (!isValuedKind(descriptor.kind)) continue;
      if (descriptor.id in this.values) continue;
      const fallback = defaultValueOf(descriptor);
      if (fallback === undefined) continue;
      this.values[descriptor.id] = fallback;
      seededAny = true;
    }

    this.deps.onDeclare(list);
    if (seededAny) this.deps.onValueChange({ ...this.values });
  }

  on(id: string, handler: (value: ControlValue) => void): Unsubscribe {
    let set = this.exact.get(id);
    if (!set) {
      set = new Set();
      this.exact.set(id, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  }

  onPrefix(
    prefix: string,
    handler: (id: string, value: ControlValue) => void
  ): Unsubscribe {
    let set = this.prefixes.get(prefix);
    if (!set) {
      set = new Set();
      this.prefixes.set(prefix, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  }

  value(id: string): ControlValue | undefined {
    return this.values[id];
  }

  /**
   * The goof writing a valued control's value.
   *
   * Same persistence path as a press, no handler dispatch: a handler that wrote back to its
   * own control would recurse, and there is nothing to react to — the goof already knows.
   */
  set(id: string, value: ControlValue): void {
    if (this.values[id] === value) return;
    this.values[id] = value;
    this.deps.onValueChange({ ...this.values });
  }

  /**
   * Replace every value wholesale, no handler dispatch — for putting a snapshot back, not for
   * a goof or a press. Unlike {@link set}, the caller is the platform restoring what a
   * streamer had, not a goof reacting to one thing changing, so there is no single id to check
   * against the current value first.
   */
  replace(values: Record<string, ControlValue>): void {
    this.values = { ...values };
    this.deps.onValueChange({ ...this.values });
  }

  currentDescriptors(): ControlDescriptor[] {
    return this.descriptors;
  }

  currentValues(): Record<string, ControlValue> {
    return { ...this.values };
  }

  /**
   * Called by the runtime when the panel presses something. Persists first (so a handler
   * that reads `controls.value(id)` sees the new value), then dispatches.
   *
   * A grid press arrives as `"<gridId>:<cellId>"`, which matches no declared descriptor —
   * that is intentional. Parameterized controls are the most likely place a "generic"
   * control system turns out not to be, so the dispatch path must not require an id to have
   * been declared ahead of time. Prefix handlers are how a goof takes delivery of a family.
   *
   * Returns whether the dispatch accomplished something, so the caller can surface a no-op
   * rather than silently swallowing a press.
   *
   * **That is deliberately not "whether a handler function ran."** A control the goof declared
   * `polled` is read on demand rather than subscribed to, and for one of those running no
   * handler *is* the success: the value was persisted above, and the pull will use it. The
   * goof says so on the descriptor because "read on demand" and "subscribed" are the same wire
   * event and nothing at dispatch time can tell them apart.
   *
   * The check lives here rather than in the runtime's `GoofInstance` because this is the one
   * path both production and the test harness go through — `test.press` returns whatever this
   * returns, so a generated test asserting `test.assert(handled, ...)` on a polled control
   * would otherwise be told a working control is dead.
   */
  dispatch(controlId: string, value: ControlValue): boolean {
    const descriptor = this.descriptors.find((d) => d.id === controlId);
    if (descriptor && isValuedKind(descriptor.kind)) {
      this.values[controlId] = value;
      this.deps.onValueChange({ ...this.values });
    }

    let handled = false;

    for (const handler of this.exact.get(controlId) ?? []) {
      handler(value);
      handled = true;
    }

    for (const [prefix, handlers] of this.prefixes) {
      if (!controlId.startsWith(prefix)) continue;
      for (const handler of handlers) {
        handler(controlId, value);
        handled = true;
      }
    }

    // Reached only when nothing was subscribed. A control the goof declared `polled` did its
    // work by having its value persisted above, and `handled` is the report of whether the
    // dispatch accomplished something — not of whether a function ran.
    if (!handled && descriptor && isPolledControl(descriptor)) return true;

    return handled;
  }

  dispose(): void {
    this.exact.clear();
    this.prefixes.clear();
  }
}
