import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  fuzzyScore,
  groupCommands,
  scoreCommand,
  type PaletteCommand,
} from "../src/app/control/[instanceId]/paletteSearch";

const command = (
  id: string,
  label: string,
  group: string,
  keywords?: string
): PaletteCommand => ({ id, label, group, keywords, run: () => {} });

describe("fuzzyScore", () => {
  test("an empty query matches everything", () => {
    assert.equal(fuzzyScore("", "anything"), 0);
    assert.equal(fuzzyScore("   ", "anything"), 0);
  });

  test("a contiguous match beats a scattered one", () => {
    const contiguous = fuzzyScore("take", "Play take: happy path");
    const scattered = fuzzyScore("take", "Toggle background chatter");
    assert.ok(contiguous !== null && scattered !== null);
    assert.ok(contiguous > scattered);
  });

  test("a scattered match must start at a word boundary", () => {
    assert.equal(fuzzyScore("voice", "The sound plays only once per chat message"), null);
    assert.ok(fuzzyScore("voice", "Setup: Voice bindings") !== null);
  });

  test("a contiguous match counts anywhere, even inside a word", () => {
    assert.ok(fuzzyScore("oice", "Voice bindings") !== null);
  });

  test("initials find a command", () => {
    assert.ok(fuzzyScore("stg", "Start the goof") !== null);
    assert.equal(fuzzyScore("zzz", "Start the goof"), null);
  });
});

describe("scoreCommand", () => {
  test("the label outweighs the group and keywords", () => {
    const byLabel = command("a", "Copy OBS URL", "Setup");
    const byKeyword = command("b", "Something else", "Setup", "obs url copy");
    const query = "copy obs";
    assert.ok((scoreCommand(query, byLabel) ?? 0) > (scoreCommand(query, byKeyword) ?? 0));
  });

  test("a command that matches nothing is dropped", () => {
    assert.equal(scoreCommand("zzz", command("a", "Start the goof", "Goof")), null);
  });
});

describe("groupCommands", () => {
  const commands = [
    command("start", "Start the goof", "Goof"),
    command("copy", "Copy OBS URL", "Setup"),
    command("voices", "Setup: Voice bindings", "Setup"),
  ];

  test("recents lead an empty search and do not repeat in their group", () => {
    const groups = groupCommands(commands, ["copy"], "");
    assert.equal(groups[0]?.name, "Recent");
    assert.deepEqual(groups[0]?.items.map((c) => c.id), ["copy"]);
    assert.deepEqual(
      groups.flatMap((g) => g.items.map((c) => c.id)),
      ["copy", "start", "voices"]
    );
  });

  test("a query ranks matches and keeps groups together", () => {
    const groups = groupCommands(commands, ["copy"], "voice");
    assert.deepEqual(
      groups.flatMap((g) => g.items.map((c) => c.id)),
      ["voices"]
    );
  });

  test("a weak scattered match is dropped next to a strong one", () => {
    const weak = command(
      "weak",
      "Play take: If the same viewer writes again, the sound plays again",
      "Takes"
    );
    const groups = groupCommands(
      [command("voices", "Setup: Voice bindings", "Setup"), weak],
      [],
      "voice"
    );
    assert.deepEqual(
      groups.flatMap((g) => g.items.map((c) => c.id)),
      ["voices"]
    );
  });
});
