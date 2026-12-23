import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export function validate(entries) {
  const ids = new Set();
  assert(Array.isArray(entries), "Expected a list of changes");
  for (const { id, version, kind, en, ru } of entries) {
    assert(typeof id === "string" && /^pr-[1-9]\d*$/.test(id) && !ids.has(id), "Invalid or duplicate PR");
    ids.add(id);
    assert(typeof version === "string" && /^0\.3\.\d+$/.test(version), `${id}: invalid version`);
    assert(["new", "improved", "fixed"].includes(kind), `${id}: expected new, improved or fixed`);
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
  const changes = entries.filter(entry => entry.version === process.argv[3]);
  const escape = s => s.replace(/[\\*_`[\]~#|]/g, "\\$&");
  if (!process.argv[3]) process.exit(0);
  for (const lang of ["en", "ru"]) {
    const english = lang === "en";
    console.log(english ? "## What’s new\n" : "## Что нового\n");
    for (const entry of changes) {
      const { title, body } = entry[lang];
      console.log(`- **${escape(title)}** — ${escape(body)}`);
    }
    if (!changes.length) console.log(english ? "Maintenance update." : "Техническое обновление.");
    console.log(english
      ? "\n**Install:** Run `Goofs-Factory-Beta.exe` on Windows or make `Goofs-Factory-Beta.AppImage` executable on Linux x64. Connect Twitch and redeem your invite. Existing installations update in the app. Crash and error reports default to On in Settings → General.\n"
      : "\n**Установка:** В Windows запустите `Goofs-Factory-Beta.exe`, в Linux x64 дайте файлу `Goofs-Factory-Beta.AppImage` право на запуск. Подключите Twitch и введите код приглашения. Если приложение уже установлено, обновите его прямо в приложении. Отчёты о сбоях и ошибках включены по умолчанию в разделе «Настройки → Общие».\n");
  }
}
