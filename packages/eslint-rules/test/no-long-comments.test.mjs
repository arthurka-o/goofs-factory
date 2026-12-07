import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Linter } from "eslint";
import plugin from "../src/index.mjs";

const linter = new Linter();

function lint(code, options) {
  return linter.verify(code, {
    plugins: { "@goofs": plugin },
    rules: { "@goofs/no-long-comments": options ? ["error", options] : "error" },
    languageOptions: { ecmaVersion: 2022, sourceType: "module" },
  });
}

describe("no-long-comments", () => {
  it("accepts a one-line comment", () => {
    assert.equal(lint("// a short note\nconst x = 1;\n").length, 0);
  });

  it("accepts two short comment lines", () => {
    assert.equal(lint("// first note\n// second note\nconst x = 1;\n").length, 0);
  });

  it("reports three comment lines", () => {
    const messages = lint("// one\n// two\n// three\nconst x = 1;\n");
    assert.equal(messages.length, 1);
    assert.equal(messages[0].line, 1);
  });

  it("reports a single long comment", () => {
    const messages = lint("// " + "x".repeat(220) + "\nconst x = 1;\n");
    assert.equal(messages.length, 1);
    assert.match(messages[0].message, /1 lines, 220 characters/);
  });

  it("accepts a two-line doc comment", () => {
    assert.equal(lint("/**\n * one\n * two\n */\nconst x = 1;\n").length, 0);
  });

  it("reports a three-line doc comment", () => {
    const messages = lint("/**\n * one\n * two\n * three\n */\nconst x = 1;\n");
    assert.equal(messages.length, 1);
    assert.equal(messages[0].line, 1);
  });

  it("ignores blank lines inside a doc comment", () => {
    assert.equal(lint("/**\n * one\n *\n * two\n */\nconst x = 1;\n").length, 0);
  });

  it("counts a one-line doc comment as one line", () => {
    assert.equal(lint("/** one */\nconst x = 1;\n").length, 0);
  });

  it("keeps comments separated by code in separate blocks", () => {
    const code = "// one\nconst x = 1;\n// two\nconst y = 2;\n";
    assert.equal(lint(code).length, 0);
  });

  it("joins adjacent comments into one block", () => {
    const code = "// one\n// two\n// three\nconst x = 1;\n";
    assert.equal(lint(code).length, 1);
  });

  it("leaves tool directives alone", () => {
    const code = "// @ts-expect-error a line is a string\nconst x = 's';\n";
    assert.equal(lint(code).length, 0);
  });

  it("honours eslint-disable-next-line", () => {
    const code =
      "// eslint-disable-next-line @goofs/no-long-comments\n// one\n// two\n// three\nconst x = 1;\n";
    assert.equal(lint(code).length, 0);
  });

  it("honours a block eslint-disable-next-line", () => {
    const code =
      "/* eslint-disable-next-line @goofs/no-long-comments */\n/**\n * one\n * two\n * three\n */\nconst x = 1;\n";
    assert.equal(lint(code).length, 0);
  });

  it("takes the limits from the rule options", () => {
    const code = "// one\n// two\n// three\nconst x = 1;\n";
    assert.equal(lint(code, { maxLines: 3, maxChars: 200 }).length, 0);
    assert.equal(lint(code, { maxLines: 2, maxChars: 200 }).length, 1);
  });

  it("does not count a JSDoc tag as prose", () => {
    const code = "/**\n * one\n * two\n * @example <Thing />\n */\nconst x = 1;\n";
    assert.equal(lint(code).length, 0);
  });

  it("counts characters across the whole block", () => {
    const code = "// " + "x".repeat(80) + "\n// " + "y".repeat(80) + "\nconst x = 1;\n";
    const options = { maxLines: 2, maxChars: 150 };
    assert.equal(lint(code, options).length, 1);
    assert.match(lint(code, options)[0].message, /2 lines, 161 characters/);
  });
});
