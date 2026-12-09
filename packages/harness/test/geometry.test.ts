import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, multiply, parseTransform, pathBoxes } from "../src/geometry";

test("a transform list composes left to right, the order SVG reads it in", () => {
  const matrix = parseTransform("translate(256 100) scale(0.5)");
  assert.deepEqual(apply(matrix, { x: 0, y: 0 }), { x: 256, y: 100 });
  assert.deepEqual(apply(matrix, { x: 10, y: 0 }), { x: 261, y: 100 });
  assert.deepEqual(multiply(parseTransform("scale(2)"), parseTransform("translate(1 1)")), parseTransform("scale(2) translate(1 1)"));
});

test("rotate turns about the origin, and about a centre when given one", () => {
  const corner = apply(parseTransform("rotate(90)"), { x: 1, y: 0 });
  assert.ok(Math.abs(corner.x) < 1e-9 && Math.abs(corner.y - 1) < 1e-9);

  const about = apply(parseTransform("rotate(180 5 5)"), { x: 5, y: 0 });
  assert.ok(Math.abs(about.x - 5) < 1e-9 && Math.abs(about.y - 10) < 1e-9);
});

test("each moveto starts its own subpath, so two ears are two boxes", () => {
  assert.deepEqual(pathBoxes("M 10 10 L 20 20 M 100 10 L 110 20"), [
    { x1: 10, y1: 10, x2: 20, y2: 20 },
    { x1: 100, y1: 10, x2: 110, y2: 20 },
  ]);
});

test("an arc bulges past its endpoints, and the box holds the bulge", () => {
  const [box] = pathBoxes("M 0 0 A 10 10 0 0 1 20 0");
  assert.ok(box.y1 <= -9.99, `expected the loop to reach y=-10, got ${box.y1}`);
  assert.ok(box.x1 >= -1e-9 && box.x2 <= 20 + 1e-9, "the arc stays within its endpoints in x");
  assert.equal(pathBoxes("M 0 0 A 0 0 0 0 1 20 0")[0].y1, 0, "a zero radius is a line");
});

test("a relative curve's repeated pairs each measure from the point they start at", () => {
  const [box] = pathBoxes("m 0 0 c 0 10 10 10 10 0 10 0 10 10 10 0");
  assert.deepEqual(box, { x1: 0, y1: 0, x2: 20, y2: 10 });
});
