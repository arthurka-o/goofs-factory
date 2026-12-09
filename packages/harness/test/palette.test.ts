import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseBrandPalette, readBrandPalette } from "../src/palette";

const CSS = `
:root {
  --brand-green: #8FD274;
  --brand-green-deep: #357023;
  --brand-accent: #F88123;
  --brand-ink: #0d1408;
  --brand-paper: #fffdf7;
  --accent: var(--brand-green);
}
:root[data-theme="light"] {
  --brand-green: #000000;
}
`;

const appCss = (): string =>
  fileURLToPath(new URL("../../../apps/web/src/app/globals.css", import.meta.url));

test("the palette is read from the stylesheet, lowercased, first declaration wins", () => {
  assert.deepEqual(parseBrandPalette(CSS), {
    green: "#8fd274",
    accent: "#f88123",
    ink: "#0d1408",
  });
});

test("a missing token is named, because a prompt with a silent gap draws the wrong colour", () => {
  assert.throws(
    () => parseBrandPalette(CSS.replace("--brand-accent: #F88123;", "")),
    /--brand-accent/
  );
});

test("three-digit values expand, so a stored palette compares equal however it was written", () => {
  const palette = parseBrandPalette(CSS.replace("--brand-ink: #0d1408;", "--brand-ink: #000;"));
  assert.equal(palette.ink, "#000000");
});

test("the app's own stylesheet carries the palette the icons are drawn with", () => {
  const palette = readBrandPalette(appCss());
  // The mascot green is the app's accent; an icon in another green would not be the product's.
  assert.equal(palette.green, "#8fd274");
  assert.equal(new Set(Object.values(palette)).size, 3, "three distinct colours");
});
