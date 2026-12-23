import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = "apps/desktop/src/rune_ui";
for (const path of readdirSync(root, { recursive: true })) {
  if (!path.endsWith(".rs")) continue;
  const source = readFileSync(join(root, path), "utf8").replace(/^\s*\/\/.*$/gm, "");
  if (path === "widgets.rs") {
    assert.equal(source.match(/\btext_input\s*\(/g)?.length, 2, "Keep Rune inputs in single_line and text_area");
    assert(source.replace(/\s+/g, "").includes("text_input(edit,style).single_line().h(height).py((height-style.line_height)/2.0)"),
      "Center the Rune line box using the field height and font line height");
  } else {
    assert(!/\btext_input(?:_owned)?\b|\.\s*single_line\s*\(/.test(source),
      `${path}: use widgets::field, field_at_height or text_area for Rune inputs`);
  }

  // Check the field's own builder chain, stopping before methods on its parent.
  const calls = /(?<!\.)\b(?:field|field_at_height|single_line|input)\s*\((?:[^()]|\([^()]*\))*\)((?:\s*\.\w+\s*\((?:[^()]|\([^()]*\))*\))*)/g;
  for (const [, chain] of source.matchAll(calls)) {
    assert(!/\.(?:h|min_h|max_h|py|pt|pb|padding|font)\s*\(/.test(chain),
      `${path}: pass the height to the shared field builder so the text stays centered`);
  }
}