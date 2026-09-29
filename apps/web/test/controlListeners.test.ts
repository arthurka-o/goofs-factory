import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ControlDescriptor } from "@goofs/goof-sdk";
import { expectsListener } from "../src/app/control/[instanceId]/controlListeners";

/**
 * "Nothing is listening" is a real defect on a button and a false alarm on an image.
 *
 * Found by Arthur using it: assigning a picture on the fullscreen-image goof raised
 * *"Nothing is listening for 'image'."* in red, and the picture went on to work. `logic.ts`
 * for that goof has no `controls.on("image")` handler, which is the correct way to write it —
 * the value is read back through `controls.value("image")` when the trigger fires. The panel
 * was reporting a normal platform-owned control as a broken one.
 *
 * The rule is a function rather than an inline check because it is positional — it needs the
 * declared controls to know the kind — and because the button case must *not* be quietly lost
 * when this is narrowed. That case is the reason the error exists.
 */

/**
 * One factory per kind, rather than a single object literal with a `kind` parameter.
 *
 * `ControlDescriptor` is a discriminated union, so an object whose `kind` is a wide union of
 * literals belongs to none of its members and TypeScript says so. The table also earns its
 * keep as a checklist: adding a kind to the SDK without a line here is a compile error, which
 * is the moment the "every other kind keeps the warning" test below starts lying.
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

const IMAGE_GOOFS_CONTROLS: ControlDescriptor[] = [
  control("image", "image"),
  control("sound", "audio"),
  control("show", "button"),
];

describe("expectsListener", () => {
  test("a button that nothing is listening for is a defect", () => {
    assert.equal(expectsListener(IMAGE_GOOFS_CONTROLS, "show"), true);
  });

  test("an image is platform-owned, so no handler is the normal case", () => {
    // The regression. The fullscreen-image goof declares no `image` handler and did the right
    // thing; the panel called it an error anyway.
    assert.equal(expectsListener(IMAGE_GOOFS_CONTROLS, "image"), false);
  });

  test("audio is the same rule, even though the runtime currently reports it handled", () => {
    // `GoofInstance.dispatchControl` returns true for an audio control with a value, because
    // assigning a clip and firing it are the same dispatch. Listed so the rule does not
    // quietly depend on that carve-out surviving.
    assert.equal(expectsListener(IMAGE_GOOFS_CONTROLS, "sound"), false);
  });

  test("a control nobody declared is treated as expecting one", () => {
    // The descriptor is the only way the panel knows a kind, so a control that vanished
    // between the render and the press has nothing to excuse it — which is the stale-control
    // case the message was written for.
    assert.equal(expectsListener(IMAGE_GOOFS_CONTROLS, "gone"), true);
    assert.equal(expectsListener([], "anything"), true);
  });

  test("every other kind keeps the warning", () => {
    for (const kind of Object.keys(FACTORIES) as Array<ControlDescriptor["kind"]>) {
      if (kind === "image" || kind === "audio") continue;
      assert.equal(expectsListener([control("c", kind)], "c"), true, `${kind} must warn`);
    }
  });
});
