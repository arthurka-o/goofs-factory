import assert from "node:assert/strict";
import { test } from "node:test";
import {
  closeEnough,
  composeIcon,
  planIcon,
  searchIcons,
  tilt,
  type IconRef,
  type IconPlan,
} from "../src/stock";
import type { IconPalette } from "../src/palette";
import { apply, boxOf, parseTransform, pathBoxes, union, type Box } from "../src/geometry";

const STOCK: IconRef[] = [
  { pack: "tabler", style: "filled", name: "chess-knight" },
  { pack: "phosphor", style: "fill", name: "chess-knight" },
  { pack: "tabler", style: "filled", name: "chess-pawn" },
  { pack: "phosphor", style: "fill", name: "microphone" },
  { pack: "tabler", style: "filled", name: "microphone-off" },
  { pack: "phosphor", style: "fill", name: "lock-key" },
];

const PALETTE: IconPalette = {
  green: "#8fd274",
  accent: "#f88123",
  ink: "#000000",
};

test("a search finds the name across packs, and prefers the solid weight", () => {
  const chess = searchIcons(STOCK, "chess knight", 10);
  assert.equal(chess[0].name, "chess-knight");
  assert.equal(chess[0].pack, "phosphor", "a filled glyph wins over an outline");
  assert.deepEqual(
    chess.map((ref) => ref.name).sort(),
    ["chess-knight", "chess-pawn"]
  );
});

test("a search keeps a prefix match but ranks an exact word higher", () => {
  const found = searchIcons(STOCK, "mic", 10);
  assert.ok(found.some((ref) => ref.name === "microphone"));
  assert.equal(searchIcons(STOCK, "submarine", 10).length, 0, "nothing invented when nothing matches");
});

test("the glyph named exactly like the query wins over a longer name that contains it", () => {
  const names: IconRef[] = [
    { pack: "tabler", style: "filled", name: "file-scissors" },
    { pack: "phosphor", style: "fill", name: "scissors" },
    { pack: "tabler", style: "filled", name: "credit-card-hand" },
    { pack: "phosphor", style: "fill", name: "hand" },
  ];
  assert.equal(searchIcons(names, "scissors", 1)[0].name, "scissors");
  assert.equal(searchIcons(names, "hand", 1)[0].name, "hand");
});

test("a three-letter name is not a prefix of a longer word it only begins", () => {
  const names: IconRef[] = [{ pack: "tabler", style: "filled", name: "bat" }];
  assert.deepEqual(searchIcons(names, "battle", 5), [], "bat is not what battle means");
});


/** Every painted box in a composed SVG, in canvas units, with the stroke counted. */
function paintedBoxes(svg: string): Box[] {
  const groups = svg.matchAll(/<g transform="matrix\(([^)]*)\)"><path d="([^"]*)"[^>]*stroke-width="([^"]+)"/g);
  const boxes: Box[] = [];
  for (const [, values, d, stroke] of groups) {
    const matrix = parseTransform(`matrix(${values})`);
    const local = union(pathBoxes(d));
    if (local === null) continue;
    const corners = [
      { x: local.x1, y: local.y1 },
      { x: local.x2, y: local.y1 },
      { x: local.x2, y: local.y2 },
      { x: local.x1, y: local.y2 },
    ].map((point) => apply(matrix, point));
    const box = boxOf(corners);
    if (box === null) continue;
    const [a, b, c, d2] = matrix;
    const pad = (Number(stroke) / 2) * Math.sqrt(Math.abs(a * d2 - b * c));
    boxes.push({ x1: box.x1 - pad, y1: box.y1 - pad, x2: box.x2 + pad, y2: box.y2 + pad });
  }
  return boxes;
}

const SCISSORS =
  "M236.52,187.09l-143-97.87a36,36,0,1,0-14.38,17.27l21.39,21.69L79.15,149.54l0,0a35.91,35.91,0,1,0,14.38,17.27l26.91-18.41L170,198.64a32.26,32.26,0,0,0,22.7,9.37,31.52,31.52,0,0,0,4.11-.27l.28,0,36.27-6.11a8,8,0,0,0,3.19-14.5Zm-162.38-97A20,20,0,1,1,80,76,20,20,0,0,1,74.14,90.13Zm0,104A20,20,0,1,1,80,180,20,20,0,0,1,74.14,194.15Zm61-101.5L169.94,57.4a32.19,32.19,0,0,1,26.84-9.14l.28,0,36,6.07a8.21,8.21,0,0,1,6.09,4.42,8,8,0,0,1-2.67,10.12l-69.93,47.85a4,4,0,0,1-4.51,0l-26.31-18A4,4,0,0,1,135.18,92.65Z";

test("a composed scissors icon has no geometry outside the canvas", () => {
  const svg = composeIcon(
    [{ slot: "main", rotate: 2, colour: "green", paths: [SCISSORS], box: 256 }],
    PALETTE
  );
  const boxes = paintedBoxes(svg);
  assert.equal(boxes.length, 1);
  for (const box of boxes) {
    assert.ok(
      box.x1 >= 0 && box.y1 >= 0 && box.x2 <= 512 && box.y2 <= 512,
      `the glyph paints outside the viewBox: ${JSON.stringify(box)}`
    );
  }
});

test("a wide glyph stays inside the canvas with a margin after its tilt", () => {
  const svg = composeIcon(
    [{ slot: "main", rotate: 45, colour: "green", paths: ["M 0 0 H 400 V 300 H 0 Z"], box: 400 }],
    PALETTE
  );
  for (const box of paintedBoxes(svg)) {
    assert.ok(
      box.x1 >= 4 - 1e-6 && box.y1 >= 4 - 1e-6 && box.x2 <= 508 + 1e-6 && box.y2 <= 508 + 1e-6,
      `the tilted glyph breaks the margin: ${JSON.stringify(box)}`
    );
  }
});

test("a filled glyph is a flat shape with an ink outline, in its slot", () => {
  const plan: IconPlan = {
    parts: [
      { icon: "phosphor/fill/chess-knight", slot: "main", rotate: 0, colour: "green" },
      { icon: "phosphor/fill/microphone", slot: "topLeft", rotate: 30, colour: "accent" },
    ],
  };
  const svg = composeIcon(
    plan.parts.map((part) => ({ ...part, paths: ["M 0 0 H 256 V 256 Z"], box: 256 })),
    PALETTE
  );

  assert.match(svg, /matrix\(/);
  assert.match(svg, /#8fd274/);
  assert.match(svg, /#f88123/);
  assert.match(svg, /fill="#8fd274" stroke="#000000"/);
});

test("the first glyph takes the middle, the others the two corners, each in its own colour", () => {
  const refs: IconRef[] = [
    { pack: "phosphor", style: "fill", name: "chess-knight" },
    { pack: "phosphor", style: "fill", name: "microphone" },
    { pack: "phosphor", style: "fill", name: "lock" },
  ];
  const plan = planIcon(refs, "Viewer Chess");

  assert.deepEqual(
    plan.parts.map((part) => [part.slot, part.colour]),
    [
      ["main", "green"],
      ["topLeft", "accent"],
      ["bottomRight", "accent"],
    ]
  );
  assert.equal(plan.parts.length, 3, "a fourth glyph has nowhere to go");
  assert.deepEqual(planIcon(refs, "Viewer Chess"), plan, "the same goof composes the same way");
});

test("a tilt stays small and is seeded, not drawn from chance", () => {
  for (const seed of ["Spotlight", "Viewer Chess", "Password Royale"]) {
    assert.ok(Math.abs(tilt(seed, 5)) <= 5);
    assert.equal(tilt(seed, 5), tilt(seed, 5));
  }
  const angles = ["a", "b", "c", "d", "e"].map((seed) => tilt(seed, 12));
  assert.ok(new Set(angles).size > 1, "different goofs get different tilts");
});

test("a typo still finds the glyph", () => {
  const match = (query: string): string[] => searchIcons(STOCK, query, 10).map((ref) => ref.name);
  assert.ok(match("microphne").includes("microphone"), "one transposition");
  assert.ok(match("chese knight").includes("chess-knight"), "one letter missing");
  assert.ok(match("micrphone").includes("microphone"), "one edit in a long word");
  assert.deepEqual(match("zzzz qqqq"), [], "a word nothing is close to stays empty");
});

test("edit distance gives up early instead of scoring every pair", () => {
  assert.equal(closeEnough("chess", "chess", 0), true);
  assert.equal(closeEnough("ches", "chess", 1), true);
  assert.equal(closeEnough("chess", "lock", 1), false);
  assert.equal(closeEnough("chess", "chessboard", 2), false, "the length gap alone settles it");
});
