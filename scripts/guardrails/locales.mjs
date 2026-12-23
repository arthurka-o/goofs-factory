import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const root = "apps/desktop/src/rune_ui/locales";
const registry = readFileSync("apps/desktop/src/rune_ui/i18n.rs", "utf8");
const slots = text => text.match(/\{[^{}]*\}/g) ?? [];
for (const language of readdirSync(root)) {
  const keys = new Map();
  for (const file of readdirSync(`${root}/${language}`)) {
    const path = `${root}/${language}/${file}`;
    assert(registry.includes(`include_str!("locales/${language}/${file}")`), `Register ${path}`);
    const source = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
    const messages = JSON.parse(source);
    assert.equal(JSON.stringify(messages, null, 2) + "\n", source, `Check duplicate keys or formatting in ${path}`);
    for (const [key, value] of Object.entries(messages)) {
      assert(!keys.has(key), `Move "${key}" shared by ${file} and ${keys.get(key)} to common.json`);
      keys.set(key, file);
      assert(value.trim(), `${path}: missing translation for "${key}"`);
      assert.deepEqual(slots(value), slots(key), `${path}: preserve placeholders in "${key}"`);
    }
  }
}