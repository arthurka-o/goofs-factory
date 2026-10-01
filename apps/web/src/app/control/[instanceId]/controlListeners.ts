import { isPolledControl, type ControlDescriptor } from "@goofs/goof-sdk";

/**
 * Whether "nothing was listening" is a defect for this control, or the normal case.
 *
 * The runtime answers a dispatch with `handled: false` whenever no handler ran. It means two
 * different things depending on how the goof consumes the control, and only one of them is a
 * defect.
 *
 * **The defect** is the button: the panel shows a control, the streamer presses it, and
 * nothing happens. There is no other way for that to surface — the panel cannot tell a dead
 * control from an idle one by looking, and a streamer has no reason to go looking. So a button
 * with no listener warns, always.
 *
 * **The normal case** is any control the platform owns and the goof *pulls*. The value is
 * persisted by the platform before the dispatch runs, and the goof reads it later through
 * `controls.value(id)` at the moment it acts — a picture's URL when the button is pressed, a
 * fade duration for the next show. Running no handler is what correct code looks like here.
 * The goof says so with `polled` on the descriptor; see `ValuedControlBase`.
 *
 * The worked example that started this: `image` and `audio` were exempted by kind, because
 * those two are near-universally platform-owned. That fixed the false alarm and left the real
 * rule unstated — `toggle`, `text` and `select` polled on demand hit exactly the same wall,
 * and Picture Pop's `fadeSeconds` did too. A `number` cannot simply join the list, because a
 * number is often genuinely subscribed (a slider that resizes a board as you drag it), and
 * the button case must not be quietly lost by widening the exemption.
 *
 * **The `image`/`audio` exemption stays, as a floor rather than the whole rule.** It was
 * written because those two kinds are near-universally platform-owned, and every bundle
 * generated before `polled` existed relies on it — a bundle is immutable code, so a goof
 * generated today cannot be retrofitted with a flag without a revision, and the false alarm
 * would come straight back. `polled` is what lets the *other* kinds be pulled, and a bundle
 * that declares it is believed whatever its kind.
 *
 * **A kind nobody declared is treated as expecting a listener.** The descriptor is how the
 * panel knows what kind of control it is, so a control that vanished between the render and
 * the press has no kind to excuse it — and that is precisely the stale-control case the error
 * was written for. The same reasoning applies to `polled`: only a declared descriptor can
 * carry it.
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
