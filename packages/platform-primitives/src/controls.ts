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

/** Control ids are free-form strings and the wire format is `{ controlId, value }`. */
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

  /** Persists like a press but dispatches no handler: a handler writing back to its own control would recurse. */
  set(id: string, value: ControlValue): void {
    if (this.values[id] === value) return;
    this.values[id] = value;
    this.deps.onValueChange({ ...this.values });
  }

  /** Replaces every value wholesale and dispatches no handlers; use only to restore a snapshot, not from a goof or a press. */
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

  /** A grid press arrives as `<gridId>:<cellId>`, matching no declared descriptor; dispatch must not require a declared id. */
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

    // A `polled` control returns true even though no handler ran: its value was persisted.
    if (!handled && descriptor && isPolledControl(descriptor)) return true;

    return handled;
  }

  dispose(): void {
    this.exact.clear();
    this.prefixes.clear();
  }
}
