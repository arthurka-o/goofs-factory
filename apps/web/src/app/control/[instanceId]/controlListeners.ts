import type { ControlDescriptor } from "@goofs/goof-sdk";

/**
 * Whether "nothing was listening" is a defect for this control, or the normal case.
 *
 * The runtime answers a dispatch with `handled: false` whenever no handler ran, and it means
 * two different things depending on the kind. For a button it is the real thing worth
 * surfacing: the panel shows a control and pressing it does nothing, which is a dead control
 * and the streamer has no other way to find out. For an **image** or an **audio** control the
 * value is owned by the platform and a handler is optional by design — see the SDK's
 * `ImageControl` and `AudioControl` doc comments, which say so in as many words for audio
 * (*"A goof does not need to handle this control for the sound to play"*) and by construction
 * for image, where the value is read back through `controls.value(...)` at the moment it
 * matters rather than pushed.
 *
 * So the picture on the fullscreen-image goof is the worked example: `logic.ts` has no
 * `controls.on("image")` handler at all, which is the correct way to write it, and assigning a
 * picture reported `handled: false`. The panel showed *"Nothing is listening for
 * 'image'."* as an error on a control that had just worked.
 *
 * Audio is in the same group but does not currently reach this path: `GoofInstance
 * .dispatchControl` broadcasts the playback and returns `true` for an audio control with a
 * value, because assigning a clip and firing it are the same dispatch. It is listed here so
 * the rule does not quietly depend on that carve-out staying.
 *
 * **A kind nobody declared is treated as expecting a listener.** The descriptor is how the
 * panel knows what kind of control it is, so a control that vanished between the render and
 * the press has no kind to excuse it — and that is precisely the stale-control case the error
 * was written for.
 */
export function expectsListener(
  controls: readonly ControlDescriptor[],
  controlId: string
): boolean {
  const kind = controls.find((c) => c.id === controlId)?.kind;
  if (kind === undefined) return true;
  return kind !== "image" && kind !== "audio";
}
