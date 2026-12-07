import { isPolledControl, type ControlDescriptor } from "@goofs/goof-sdk";

/**
 * Do not widen the `image`/`audio` exemption to `number`; numbers are often subscribed.
 * Pre-`polled` bundles rely on the `image`/`audio` exemption; it cannot be removed.
 */
export function expectsListener(
  controls: readonly ControlDescriptor[],
  controlId: string
): boolean {
  const descriptor = controls.find((c) => c.id === controlId);
  if (descriptor === undefined) return true;
  if (descriptor.kind === "image" || descriptor.kind === "audio") return false;
  return !isPolledControl(descriptor);
}
