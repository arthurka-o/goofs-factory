import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";

/**
 * Drop only controls the previous manifest declared and the new one omits; runtime ids stay.
 * Prune only on version change, so conditionally declared controls survive a mode switch.
 */
export function pruneControlValues(
  values: Record<string, ControlValue>,
  previous: ControlDescriptor[],
  next: ControlDescriptor[]
): { values: Record<string, ControlValue>; dropped: string[] } {
  const nextIds = new Set(next.map((c) => c.id));
  const dropped = previous
    .map((c) => c.id)
    .filter((id) => !nextIds.has(id) && id in values);

  if (dropped.length === 0) return { values, dropped };

  const kept = Object.fromEntries(
    Object.entries(values).filter(([id]) => !dropped.includes(id))
  );
  return { values: kept, dropped };
}

/** Manifests are stored as JSON, so they arrive as `unknown` and may predate the current shape. */
export function asDescriptors(manifest: unknown): ControlDescriptor[] {
  return Array.isArray(manifest) ? (manifest as ControlDescriptor[]) : [];
}
