import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { isValuedKind, type ControlDescriptor } from "@goofs/goof-sdk";
import { expectsListener } from "../src/app/control/[instanceId]/controlListeners";

/** Exemption is per control: `polled` on the descriptor, never by kind. A `button` cannot carry `polled`, so a button press still warns. */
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

/** `polled` is valid only on a valued kind; marking a button polled is a compile error, and the runtime check throws. */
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
    // Only a declared descriptor carries `polled`; a control missing from the list has no exemption and still warns.
    assert.equal(expectsListener(PICTURE_POP_CONTROLS, "gone"), true);
    assert.equal(expectsListener([], "anything"), true);
  });

  test("a polled control that ran no handler is the normal case, not an error", () => {
    assert.equal(expectsListener(PICTURE_POP_CONTROLS, "fadeSeconds"), false);
  });

  test("a bundle from before `polled` existed keeps its image and audio exemption", () => {
    // Stored bundles predate `polled` and cannot be revised, so image and audio stay exempt by kind for them.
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
    // A subscribed but silent control must still warn; exempting a whole kind would neuter the signal.
    for (const kind of Object.keys(FACTORIES) as Array<ControlDescriptor["kind"]>) {
      if (kind === "image" || kind === "audio") continue;
      assert.equal(
        expectsListener([control("c", kind)], "c"),
        true,
        `${kind} must still warn when subscribed and silent`
      );
    }
  });

  test("polled: false is not an exemption", () => {
    // Stated explicitly so the flag cannot be softened into "any value" by a generator.
    assert.equal(
      expectsListener([{ id: "c", kind: "number", label: "c", polled: false }], "c"),
      true
    );
  });
});
