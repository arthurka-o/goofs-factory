import type { ControlDescriptor, ControlValue } from "@goofs/goof-sdk";

/**
 * Drops values belonging to controls the new code no longer declares.
 *
 * Valued controls persist on the instance, which is the whole point — a streamer's board, voice
 * or threshold has to survive a reload, a restart, and the gap between two streams. The cost is
 * that a value outlives the control: rename or remove one in a new bundle version and its value
 * sits in the row forever, invisible in the panel and confusing in the database.
 *
 * The rule is deliberately narrow: drop what the **previous** version declared and the new one
 * does not. Anything else is left alone, and that exclusion is the important half — a goof may
 * declare valued controls at runtime that appear in no manifest at all (a field per persona, a
 * threshold per team), and those are exactly the values a streamer would be most annoyed to
 * lose. The platform cannot tell a runtime-invented id from a stale one, so it does not guess;
 * it only acts on what two manifests disagree about.
 *
 * A version change is also the only moment this can be decided. Pruning against whatever a goof
 * last declared would look equivalent and is not: a goof that declares a control conditionally
 * — visible in one mode, absent in another — would have the streamer's setting deleted by a
 * mode switch.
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
