import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";

/**
 * Drop only controls the previous declaration named and the new one omits; runtime ids stay.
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
