import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const file = "packaging/changelog.json";
const entries = JSON.parse(readFileSync(file, "utf8"));
const ids = new Set();
assert(Array.isArray(entries) && entries.length, `${file}: expected a list of changes`);
for (const { id, kind, en, ru } of entries) {
  assert(typeof id === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id) && !ids.has(id), `Invalid or duplicate change id: ${id}`);
  ids.add(id);
  assert(["new", "improved", "fixed"].includes(kind), `${id}: expected new, improved or fixed`);
  for (const [locale, text] of Object.entries({ en, ru })) {
    for (const [field, limit] of [["title", 80], ["body", 300]]) {
      const value = text?.[field];
      assert(typeof value === "string" && value.trim() === value && value.length > 0 &&
        value.length <= limit && !/[\r\n]/.test(value), `${id}: expected ${locale}.${field} on one line (1–${limit} characters)`);
    }
  }
}

const previous = process.argv[2];
if (previous) {
  assert(/^v0\.3\.\d+$/.test(previous), "Expected a beta tag");
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  const old = git("ls-tree", "--name-only", previous, "--", file)
    ? JSON.parse(git("show", `${previous}:${file}`)) : [];
  const seen = new Set(old.map(entry => entry.id));
  const changes = entries.filter(entry => !seen.has(entry.id));
  for (const lang of ["en", "ru"]) {
    const english = lang === "en";
    console.log(english ? "## What’s new\n" : "## Что нового\n");
    for (const entry of changes) {
      const { title, body } = entry[lang];
      console.log(`- **${title}** — ${body}`);
    }
    if (!changes.length) console.log(english ? "Maintenance update." : "Техническое обновление.");
    console.log(english
      ? "\n**Install:** Run `Goofs-Factory-Beta.exe` on Windows or make `Goofs-Factory-Beta.AppImage` executable on Linux x64. Connect Twitch and redeem your invite. Existing installations update in the app. Crash and error reports default to On in Settings → General.\n"
      : "\n**Установка:** В Windows запустите `Goofs-Factory-Beta.exe`, в Linux x64 дайте файлу `Goofs-Factory-Beta.AppImage` право на запуск. Подключите Twitch и введите код приглашения. Если приложение уже установлено, обновите его прямо в приложении. Отчёты о сбоях и ошибках включены по умолчанию в разделе «Настройки → Общие».\n");
  }
}
