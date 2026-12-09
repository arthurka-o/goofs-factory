import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { BuildResult, Harness, Model } from "@goofs/harness";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import type { Usage } from "@goofs/types";
import { runCli, type Cli } from "../scripts/harness";
import { readBundle } from "./harness";

/**
 * The script's own behaviour — the batteries it reads, what it prints, what it writes. The stages
 * it drives inside the harness are the harness's tests; these are the ones that belong to the CLI.
 */

const USAGE: Usage = { provider: "fake", model: "fake-1", inputTokens: 7, outputTokens: 11 };

let dir: string;
let files: GoofBundleFiles;
let lines: string[];
let cli: Cli;

/** What the fake harness answers next. */
const script: { build?: BuildResult[] } = {};

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-harness-cli-"));
  files = await readBundle("bingo");
  lines = [];

  const harness: Harness = {
    build: async (input) => {
      input.emit({ kind: "stage", stage: "scenarios", status: "ok", usage: USAGE });
      return script.build!.shift()!;
    },
    open: () => {
      throw new Error("not used");
    },
    changelog: async () => {
      throw new Error("not used");
    },
    icon: async () => {
      throw new Error("not used");
    },
  };
  const model: Model = {
    name: "fake",
    model: "fake-1",
    complete: async (request) => {
      return { object: request.schema.parse({ name: "Brawl", players: 4, rules: ["one", "two"] }), usage: USAGE };
    },
    chat: async () => {
      throw new Error("not used");
    },
  };
  cli = {
    model, harness, example: { description: "an example", files },
    runTests: async () => [], platforms: ["twitch"], say: (line) => lines.push(line),
  };
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("the harness CLI", () => {
  test("build drafts the sentences, approves them, and writes the bundle it built", async () => {
    const sentences = [{ text: "a square can be marked from the panel", outward: false }];
    const built: BuildResult = {
      outcome: "built", files, name: "Bingo Board", summary: "A board the streamer marks.",
      caveats: ["It does not shout."], scenarios: sentences, usage: USAGE,
    };
    script.build = [{ outcome: "scenarios", scenarios: sentences }, built];

    const out = join(dir, "built");
    const code = await runCli(["build", "a bingo board", "--out", out], cli);

    assert.equal(code, 0);
    assert.match(lines[0], /^\s+\{"kind":"stage"/, "the run's events are printed as they arrive");
    assert.deepEqual(
      lines.filter((line) => !line.startsWith("  {")),
      ["built", "Bingo Board: A board the streamer marks.", "  caveat: It does not shout."]
    );
    assert.equal(await readFile(join(out, "logic.ts"), "utf8"), files["logic.ts"]);
  });

  test("build reports a refusal with its reason and fails the run", async () => {
    const report = { outcome: "cannot_build", reason: "No viewer count.", overridable: true } as const;
    script.build = [{ outcome: "blocked", report }];
    lines = [];

    const code = await runCli(["build", "show the viewer count"], cli);

    assert.equal(code, 1);
    assert.deepEqual(lines.filter((line) => !line.startsWith("  {")), ["blocked", "cannot_build: No viewer count."]);
  });

  test("llm answers through the model port and prints what came back", async () => {
    lines = [];

    const code = await runCli(["llm"], cli);

    assert.equal(code, 0);
    assert.equal(lines[0], 'fake/fake-1: {"name":"Brawl","players":4,"rules":["one","two"]} — 7 in / 11 out');
  });

  test("an unknown subcommand prints the usage and exits non-zero", async () => {
    lines = [];

    const code = await runCli(["nonsense"], cli);

    assert.equal(code, 2);
    assert.match(lines[0], /^harness <command>/);
  });
});
