import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export function validate(entries) {
  const ids = new Set();
  assert(Array.isArray(entries), "Expected a list of changes");
  for (const { id, version, kind, grouped, en, ru } of entries) {
    assert(typeof id === "string" && /^pr-[1-9]\d*$/.test(id) && !ids.has(id), "Invalid or duplicate PR");
    ids.add(id);
    assert(typeof version === "string" && /^0\.3\.\d+$/.test(version), `${id}: invalid version`);
    assert(["new", "improved", "fixed"].includes(kind), `${id}: expected new, improved or fixed`);
    assert(grouped === undefined || (grouped === true && kind === "fixed"), `${id}: invalid fix group`);
    for (const [locale, text] of Object.entries({ en, ru })) {
      for (const [field, limit] of [["title", 80], ["body", 300]]) {
        const value = text?.[field];
        assert(typeof value === "string" && value.trim() === value && value.length > 0 &&
          value.length <= limit && !/[\p{Cc}\p{Cf}<>@]|https?:|www\.|\]\(/iu.test(value),
        `${id}: expected plain ${locale}.${field} (1–${limit} characters)`);
      }
    }
    assert(/[a-z]/i.test(en.body) && /[а-яё]/i.test(ru.body), `${id}: expected English and Russian`);
  }
}

if (import.meta.main) {
  const entries = JSON.parse(readFileSync(process.argv[2], "utf8"));
  validate(entries);
  const escape = s => s.replace(/[\\*_`[\]~#|]/g, "\\$&");
  if (!process.argv[3]) process.exit(0);
  const patch = version => Number(version.split(".")[2]);
  const end = patch(process.argv[3]);
  const start = process.argv[4] ? patch(process.argv[4]) : end - 1;
  const range = entries.filter(entry => patch(entry.version) > start && patch(entry.version) <= end);
  const changes = range.filter(entry => !entry.grouped);
  const fixes = range.find(entry => entry.grouped);
  if (fixes) changes.push(fixes);
  console.log("## What’s new\n");
  for (const { en: { title, body } } of changes) {
    console.log(`- **${escape(title)}** — ${escape(body)}`);
  }
  if (!changes.length) console.log("Maintenance update.");
  console.log("\n**Install:** Run `Goofs-Factory-Beta.exe` on Windows or make `Goofs-Factory-Beta.AppImage` executable on Linux x64. Connect Twitch and redeem your invite. Existing installations update in the app. Crash and error reports default to On in Settings → General.\n");
}
