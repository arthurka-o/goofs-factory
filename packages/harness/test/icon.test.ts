import assert from "node:assert/strict";
import { test } from "node:test";

import type { HarnessDeps } from "../src/api";
import { createIcon } from "../src/icon";
import type { IconPalette } from "../src/palette";
import type { Model, RunEvent, Usage } from "../src/ports";

const PALETTE: IconPalette = {
  green: "#8fd274",
  accent: "#f88123",
  ink: "#000000",
};

const usage = (outputTokens: number): Usage => ({ provider: "test", model: "scripted", inputTokens: 10, outputTokens });

/** A stock that maps each keyword to a glyph, and remembers what it was asked. */
function fakeStock(byKeyword: Record<string, string[]>) {
  const searched: string[] = [];
  return {
    searched,
    stock: {
      search(query: string) {
        searched.push(query);
        return (byKeyword[query] ?? []).map((name) => ({ pack: "tabler", style: "outline", name }));
      },
      async glyph(ref: { name: string }) {
        if (ref.name === "empty") throw new Error(`${ref.name}: no path data`);
        return { paths: ["M 0 0 H 256 V 256 Z"], box: 256 };
      },
    },
  };
}

/** A model that answers once and refuses to be a conversation. */
function answers(object: Record<string, unknown>) {
  const prompts: string[] = [];
  const model: Model = {
    name: "test",
    model: "scripted",
    async complete(req) {
      prompts.push(req.prompt);
      return { object: object as never, usage: usage(7) };
    },
    async chat() {
      throw new Error("the icon stage is one call, not a loop");
    },
  };
  const deps: HarnessDeps = {
    model,
    runTests: async () => [],
    example: { description: "a counter", files: {} },
  };
  return { prompts, icon: createIcon(deps) };
}

/** A model that answers one keyword list. */
function scripted(keywords: string[]) {
  return answers({ keywords });
}

function input(stock: ReturnType<typeof fakeStock>["stock"]) {
  return {
    name: "Viewer Chess",
    description: "every chess piece is a viewer",
    scenarios: [{ text: "Each piece is labelled.", outward: false }],
    palette: PALETTE,
    stock,
    signal: new AbortController().signal,
    emit: (_event: RunEvent) => {},
  };
}

test("the stage names the goof's objects and the stock is drawn where they land", async () => {
  const { stock, searched } = fakeStock({
    "chess knight": ["knight", "chess-pawn"],
    microphone: ["microphone"],
    padlock: ["lock"],
  });
  const { icon, prompts } = scripted(["chess knight", "microphone", "padlock", "chat bubble"]);

  const result = await icon(input(stock));

  assert.deepEqual(
    searched,
    ["Viewer Chess", "chess knight", "microphone", "padlock"],
    "the name is tried first, and it stops once the picture is full"
  );
  assert.deepEqual(
    result.plan.parts.map((part) => [part.icon, part.slot, part.colour]),
    [
      ["tabler/outline/knight", "main", "green"],
      ["tabler/outline/microphone", "topLeft", "accent"],
      ["tabler/outline/lock", "bottomRight", "accent"],
    ]
  );
  assert.equal(result.idea, "knight + microphone + lock");
  assert.equal(result.alt, "An icon of knight, microphone, lock.");
  assert.match(result.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 512 512">/);
  assert.ok(result.svg.includes(PALETTE.green), "the mark is drawn in the brand palette");
  assert.match(prompts[0], /Viewer Chess/, "the call carries the goof's name");
});

test("a goof played with a small set draws the set, its named symbol in the centre", async () => {
  const { stock } = fakeStock({
    "Rock Paper Scissors Royale": ["scissors"],
    fist: ["hand-fist"],
    "flat hand": ["hand"],
    scissors: ["scissors"],
  });
  const { icon } = answers({
    played: true,
    members: [
      { member: "rock", shown: "fist" },
      { member: "paper", shown: "flat hand" },
      { member: "scissors", shown: "scissors" },
    ],
    keywords: ["grid"],
  });

  const result = await icon({ ...input(stock), name: "Rock Paper Scissors Royale" });

  assert.deepEqual(
    result.plan.parts.map((part) => part.icon),
    ["tabler/outline/scissors", "tabler/outline/hand-fist", "tabler/outline/hand"],
    "the whole played set, not the grid a keyword list would have drawn"
  );

  // A shape word the stock does not use falls back to the symbol's own name.
  const { stock: loose } = fakeStock({
    "Rock Paper Scissors Royale": ["scissors"],
    fist: ["hand-fist"],
    "flat hand": ["hand"],
    blades: [],
    scissors: ["scissors"],
  });
  const second = await answers({
    played: true,
    members: [
      { member: "rock", shown: "fist" },
      { member: "paper", shown: "flat hand" },
      { member: "scissors", shown: "blades" },
    ],
    keywords: ["grid"],
  }).icon({ ...input(loose), name: "Rock Paper Scissors Royale" });
  assert.deepEqual(
    second.plan.parts.map((part) => part.icon),
    ["tabler/outline/scissors", "tabler/outline/hand-fist", "tabler/outline/hand"],
    "the third symbol draws from its own name when its shape word has no glyph"
  );
});

test("a set of two symbols draws both, even when no other word has a glyph", async () => {
  const { stock } = fakeStock({ coin: ["coin"], card: ["card"] });
  const { icon } = answers({
    played: true,
    members: [
      { member: "heads", shown: "coin" },
      { member: "tails", shown: "card" },
    ],
    keywords: [],
  });

  const result = await icon({ ...input(stock), name: "Coin Flip" });

  assert.deepEqual(
    result.plan.parts.map((part) => part.icon),
    ["tabler/outline/coin", "tabler/outline/card"],
    "a two-symbol set is still a set"
  );
});

test("a set whose shapes the stock cannot draw is repaired from pictures", async () => {
  const { stock } = fakeStock({ fist: ["hand-fist"], hand: ["hand"], point: ["hand-point"] });
  let calls = 0;
  const model: Model = {
    name: "test",
    model: "scripted",
    async complete(req) {
      calls += 1;
      const object = req.prompt.includes("name the picture instead of the word")
        ? {
            shapes: [
              { symbol: "rock", shown: "fist" },
              { symbol: "paper", shown: "hand" },
              { symbol: "scissors", shown: "point" },
            ],
          }
        : {
            played: true,
            members: [
              { member: "rock", shown: "fist" },
              { member: "paper", shown: "hand" },
              { member: "scissors", shown: "blades" },
            ],
            keywords: [],
          };
      return { object: object as never, usage: usage(7) };
    },
    async chat() {
      throw new Error("the icon stage is one call, not a loop");
    },
  };
  const icon = createIcon({
    model,
    runTests: async () => [],
    example: { description: "a counter", files: {} },
  });

  const result = await icon({ ...input(stock), name: "Rock Paper Scissors Royale" });

  assert.deepEqual(
    result.plan.parts.map((part) => part.icon),
    ["tabler/outline/hand-fist", "tabler/outline/hand", "tabler/outline/hand-point"],
    "the repaired shapes replace the symbols the stock could not draw"
  );
  assert.equal(calls, 5, "four set calls, then one repair call");
});

test("a word nothing matches is passed over, and so is a glyph with no path data", async () => {
  const { stock } = fakeStock({
    submarine: [],
    microphone: ["empty", "microphone"],
    padlock: ["lock"],
  });
  const { icon } = scripted(["submarine", "microphone", "padlock"]);

  const result = await icon(input(stock));
  assert.deepEqual(
    result.plan.parts.map((part) => part.icon),
    ["tabler/outline/microphone", "tabler/outline/lock"]
  );
});

test("the goof's name supplies the main object before any keyword does", async () => {
  const { stock } = fakeStock({ "Viewer Chess": ["chess"], robot: ["robot"] });
  const { icon } = scripted(["robot"]);

  const result = await icon(input(stock));
  assert.deepEqual(
    result.plan.parts.map((part) => [part.icon, part.slot]),
    [
      ["tabler/outline/chess", "main"],
      ["tabler/outline/robot", "topLeft"],
    ]
  );
});

test("the answer's first word is the subject, even when the goof never says it", async () => {
  const { stock, searched } = fakeStock({ submarine: ["submarine"], chessboard: ["chess"] });
  const { icon } = scripted(["submarine", "chessboard"]);

  const result = await icon(input(stock));
  assert.deepEqual(
    searched.slice(0, 2),
    ["Viewer Chess", "submarine"],
    "the answer's own order decides, not whether the goof's words mention it"
  );
  assert.equal(result.plan.parts[0].icon, "tabler/outline/submarine");
});

test("a second keyword that names the same glyph does not draw it twice", async () => {
  const { stock } = fakeStock({ robot: ["robot"], "chat bot": ["robot", "chat"] });
  const { icon } = scripted(["robot", "chat bot"]);

  const result = await icon(input(stock));
  assert.deepEqual(
    result.plan.parts.map((part) => part.icon),
    ["tabler/outline/robot", "tabler/outline/chat"]
  );
});

test("no drawable glyph at all is an error, not an empty icon", async () => {
  const { stock } = fakeStock({ submarine: [], zzz: [] });
  const { icon } = scripted(["submarine", "zzz"]);
  await assert.rejects(icon(input(stock)), /No glyph in the stock matches "Viewer Chess"/);
});

test("the keyword list is capped before it is searched", async () => {
  const words = Array.from({ length: 30 }, (_, at) => `word-${at}`);
  const { stock, searched } = fakeStock({});
  const { icon } = scripted(words);

  await assert.rejects(icon(input(stock)), /No glyph/);
  assert.equal(
    searched.length,
    42,
    "the name and at most twenty keywords, once for objects and once for chrome"
  );
});

test("the same goof draws the same icon", async () => {
  const { stock } = fakeStock({ robot: ["robot"], chat: ["chat"], lock: ["lock"] });
  const first = await scripted(["robot", "chat", "lock"]).icon(input(stock));
  const second = await scripted(["robot", "chat", "lock"]).icon(input(stock));
  assert.equal(first.svg, second.svg);
});
