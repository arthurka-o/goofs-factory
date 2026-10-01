import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { isValuedKind, type ControlDescriptor } from "@goofs/goof-sdk";
import { expectsListener } from "../src/app/control/[instanceId]/controlListeners";

/**
 * "Nothing is listening" is a real defect on a dead button and a false alarm on a polled
 * control.
 *
 * Found by Arthur using it, twice, for the same reason. Assigning a picture on the
 * fullscreen-image goof raised *"Nothing is listening for 'image'."* in red and the picture
 * went on to work. Then changing the fade duration on the fullscreen-picture goof raised the
 * same thing for `fadeSeconds` and the picture went on to work. Both goofs read their valued
 * controls with `controls.value(id)` when the trigger fires, which is the correct way to write
 * them — the value is persisted by the platform before the dispatch, so running no handler is
 * what correct code looks like.
 *
 * The first fix exempted `image` and `audio` **by kind**, which closed those two and left the
 * real rule unstated: `toggle`, `text` and `select` hit the same wall, and so did a `number`,
 * because a number is frequently genuinely subscribed. The exemption is now per control —
 * `polled` on the descriptor — and `button` still cannot carry it.
 *
 * The rule is a function rather than an inline check because it is positional — it needs the
 * declared controls — and because the button case must *not* be quietly lost when this is
 * narrowed. That case is the reason the error exists.
 */

/**
 * One factory per kind, rather than a single object literal with a `kind` parameter.
 *
 * `ControlDescriptor` is a discriminated union, so an object whose `kind` is a wide union of
 * literals belongs to none of its members and TypeScript says so. The table also earns its
 * keep as a checklist: adding a kind to the SDK without a line here is a compile error, which
 * is the moment the per-kind test below starts lying about a kind nobody has considered.
 */
const FACTORIES: {
  [K in ControlDescriptor["kind"]]: (id: string) => Extract<ControlDescriptor, { kind: K }>;
} = {
  button: (id) => ({ id, kind: "button", label: id }),
  text: (id) => ({ id, kind: "text", label: id }),
  number: (id) => ({ id, kind: "number", label: id }),
  toggle: (id) => ({ id, kind: "toggle", label: id }),
  select: (id) => ({ id, kind: "select", label: id, options: [{ value: "a", label: "A" }] }),
  image: (id) => ({ id, kind: "image", label: id }),
  audio: (id) => ({ id, kind: "audio", label: id }),
  grid: (id) => ({ id, kind: "grid", label: id, rows: 1, cols: 1, cells: [{ id: "cell:0" }] }),
};

const control = (id: string, kind: ControlDescriptor["kind"]): ControlDescriptor =>
  FACTORIES[kind](id);

/**
 * A valued control the goof reads on demand, as opposed to subscribing to.
 *
 * The `K` generic is the load-bearing part: it restricts the spread to a valued member, so
 * spreading a button with `polled` is a compile error rather than something this helper has
 * to guard at runtime. That is the guarantee the SDK is making — a transient control has no
 * value to pull — stated as a type, so a bundle that gets it wrong fails validation instead of
 * shipping.
 */
const polled = <K extends ControlDescriptor["kind"]>(
  id: string,
  kind: K
): Extract<ControlDescriptor, { kind: K }> & { polled: true } => {
  const descriptor = control(id, kind) as Extract<ControlDescriptor, { kind: K }>;
  if (!isValuedKind(kind)) throw new Error(`${kind} is not a valued kind and cannot be polled`);
  return Object.assign({}, descriptor, { polled: true as const });
};

const PICTURE_POP_CONTROLS: ControlDescriptor[] = [
  polled("picture", "image"),
  polled("sound", "audio"),
  control("show", "button"),
  polled("fadeSeconds", "number"),
];

describe("expectsListener", () => {
  test("a button that nothing is listening for is a defect", () => {
    assert.equal(expectsListener(PICTURE_POP_CONTROLS, "show"), true);
  });

  test("a control nobody declared is treated as expecting one", () => {
    // The descriptor is the only way the panel knows a kind, so a control that vanished
    // between the render and the press has nothing to excuse it — which is the stale-control
    // case the message was written for. Same for `polled`: only a declaration carries it.
    assert.equal(expectsListener(PICTURE_POP_CONTROLS, "gone"), true);
    assert.equal(expectsListener([], "anything"), true);
  });

  test("a polled control that ran no handler is the normal case, not an error", () => {
    // The regression. `fadeSeconds` on the fullscreen-picture goof is read inside the `show`
    // handler — the next show uses the streamer's latest value — and the panel raised a red
    // *"Nothing is listening"* on a control that works. Found by Arthur using it.
    assert.equal(expectsListener(PICTURE_POP_CONTROLS, "fadeSeconds"), false);
  });

  test("a bundle from before `polled` existed keeps its image and audio exemption", () => {
    // Bundles are immutable code, so a goof generated before this flag cannot be retrofitted
    // without a revision. Dropping the kind exemption would bring the false alarm straight
    // back for every stored goof — which is the bug this whole change is about. A button and a
    // grid in the same list are unaffected: the exemption was never theirs.
    const prePolled: ControlDescriptor[] = [
      control("picture", "image"),
      control("sound", "audio"),
      control("show", "button"),
      control("board", "grid"),
      control("count", "number"),
    ];
    assert.equal(expectsListener(prePolled, "picture"), false);
    assert.equal(expectsListener(prePolled, "sound"), false);
    assert.equal(expectsListener(prePolled, "show"), true, "a dead button still warns");
    assert.equal(expectsListener(prePolled, "board"), true, "and so does a dead grid press");
    assert.equal(
      expectsListener(prePolled, "count"),
      true,
      "a number still needs the declaration; the kind floor does not stretch to it"
    );
  });

  test("any valued kind can be polled, not just image and audio", () => {
    // The kind exemption fixed those two and left `toggle`, `text`, `select` and `number`
    // raising the same false alarm on a pulled control. `polled` is the per-control form, so
    // each valued kind gets both cases here — and the two exemption routes are checked
    // separately above, because they overlap on purpose.
    for (const kind of Object.keys(FACTORIES) as Array<ControlDescriptor["kind"]>) {
      if (!isValuedKind(kind)) continue;
      assert.equal(
        expectsListener([polled("c", kind)], "c"),
        false,
        `${kind} must be excusable when pulled`
      );
    }
  });

  test("a subscribed-but-silent control still warns, so the signal is not neutered", () => {
    // The cost of exempting a whole kind: a number slider a streamer drags to resize a board
    // has a handler, but if a generation forgets it the warning is the only thing that says
    // so. `polled` being absent must therefore still be an error, for every kind but the two
    // already exempted — and the button case above is what that protects.
    for (const kind of Object.keys(FACTORIES) as Array<ControlDescriptor["kind"]>) {
      if (kind === "image" || kind === "audio") continue;
      assert.equal(
        expectsListener([control("c", kind)], "c"),
        true,
        `${kind} must still warn when subscribed and silent`
      );
    }
  });

  test("a subscribed-but-silent control still warns, so the signal is not neutered", () => {
    // The cost of exempting a whole kind: a number slider a streamer drags to resize a board
    // has a handler, but if a generation forgets it the warning is the only thing that says
    // so. `polled` being absent must therefore still be an error, for every kind.
    assert.equal(expectsListener([control("count", "number")], "count"), true);
    assert.equal(expectsListener([control("flag", "toggle")], "flag"), true);
  });

  test("polled: false is not an exemption", () => {
    // Stated explicitly so the flag cannot be softened into "any value" by a generator.
    assert.equal(
      expectsListener([{ id: "c", kind: "number", label: "c", polled: false }], "c"),
      true
    );
  });
});
