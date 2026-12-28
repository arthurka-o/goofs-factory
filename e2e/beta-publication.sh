#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
export RUNNER_TEMP
RUNNER_TEMP=$(mktemp -d)
trap 'rm -rf "$RUNNER_TEMP"' EXIT
cd "$RUNNER_TEMP"
ln -s "$root/scripts" scripts
mkdir assets
node --input-type=module - "$root/e2e/fixtures/changelog.json" 2> warnings <<'JS' || { cat warnings >&2; exit 1; }
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { change, collect } from "./scripts/generate-release-notes.mjs";

const fixture = JSON.parse(readFileSync(process.argv[2], "utf8"));
const history = fixture.slice(2);
const ungrouped = [fixture[0], ...history];
const prs = [53, 102, 103].map(pr => ({ pr }));
const valid = { ...fixture[0], pr: 102 };
const invalid = { ...valid, pr: 53, ru: { ...valid.ru, body: "я".repeat(301) } };
const calls = [];
const notes = await collect("0.3.7", history, prs, async batch => {
  calls.push(batch.map(item => item.pr));
  return calls.length === 1 ? [invalid, valid, { pr: 103, kind: "internal" }] : [invalid];
});
assert.deepEqual(calls, [[53, 102, 103], [53]]);
assert.deepEqual(notes, ungrouped);

const labels = [{ name: "minor-fix" }];
const fixes = [
  change({ number: 105, title: "Button spacing", labels }),
  change({ number: 104, title: "Typo", labels }),
];
const reconnect = {
  pr: 106, kind: "fixed",
  en: { title: "Twitch chat", body: "Reconnect Twitch to receive chat messages again." },
  ru: { title: "Чат Twitch", body: "Подключите Twitch заново, чтобы снова получать сообщения чата." },
};
const translate = async batch => batch.map(({ pr }) => pr === 106 ? reconnect : {
  ...valid, pr, kind: pr === 102 ? "new" : "fixed",
});
const grouped = await collect("0.3.7", history, [...fixes, { pr: 102 }], translate);
assert.deepEqual(grouped, fixture);
writeFileSync("assets/changelog.json", JSON.stringify(grouped, null, 2) + "\n");

const action = change({ number: 106, title: "Reconnect Twitch", labels: [{ name: "bug" }] });
const feature = change({ number: 102, title: "Past updates", labels });
const single = await collect("0.3.7", history, [fixes[0], action, feature], translate);
assert.deepEqual(single.map(row => row.id), ["pr-105", "pr-106", "pr-102", "pr-101", "pr-100"]);
assert.deepEqual(single[0].en, valid.en);
const mixed = await collect("0.3.7", history, [...fixes, action, feature], translate);
assert.deepEqual(mixed.map(row => row.id), ["pr-106", "pr-102", "pr-105", "pr-101", "pr-100"]);
assert.deepEqual(mixed[0].en, reconnect.en);
assert.deepEqual(mixed[0].ru, reconnect.ru);
assert.deepEqual(mixed.slice(1), fixture);

const recovered = await collect("0.3.7", history, prs, async batch => batch.length === 3
  ? [invalid, valid, null, { pr: 999, kind: "new" }]
  : [{ ...valid, pr: 53 }, { pr: 103, kind: "internal" }]);
assert.deepEqual(recovered.map(row => row.id), ["pr-53", "pr-102", "pr-101", "pr-100"]);
const verbose = [
  { ...valid, en: { ...valid.en, body: "Open Settings. Read the notes." } },
  { ...valid, ru: { ...valid.ru, body: "Что изменилось? Смотрите в настройках." } },
  { ...valid, en: { ...valid.en, title: "A".repeat(41) } },
  { ...valid, ru: { ...valid.ru, body: "Я".repeat(100) + "." } },
];
for (const reply of verbose) {
  const attempts = [];
  const shorter = await collect("0.3.7", history, prs.slice(1), async batch => {
    attempts.push(batch.map(item => item.pr));
    return attempts.length === 1 ? [reply, { pr: 103, kind: "internal" }] : [valid];
  });
  assert.deepEqual(attempts, [[102, 103], [102]]);
  assert.deepEqual(shorter, ungrouped);
}
await assert.rejects(collect("0.3.7", [invalid], [], async () => []), /expected plain ru.body/);
JS
grep -q 'Omitting invalid bilingual summary for PR #53' warnings
export GITHUB_REPOSITORY=sample/goofs GITHUB_SHA=abc123 PREVIOUS_BETA=v0.3.6 GOOFS_UPDATE_VERSION=0.3.7
export GITHUB_OUTPUT="$RUNNER_TEMP/output"
unset GOOFS_UPDATE_KEY
for ext in exe AppImage bin; do printf 'sample %s' "$ext" > "assets/Goofs-Factory-Beta.$ext"; done
node scripts/update-feed.mjs keygen beta "$RUNNER_TEMP/keys" >/dev/null
node scripts/update-feed.mjs sign beta "$RUNNER_TEMP/keys" 0.3.7 8 \
  https://github.com/sample/goofs/releases/download/v0.3.7/ \
  linux-x86_64=assets/Goofs-Factory-Beta.AppImage windows-x86_64=assets/Goofs-Factory-Beta.bin > assets/beta.json

git() {
  case "$1" in
    merge-base) return 0 ;;
    rev-parse) if [[ $2 == v0.3.6* ]]; then echo old; else echo abc123; fi ;;
    rev-list)
      if [[ $3 == --count ]]; then echo 4; return; fi
      [[ $5 == refs/remotes/origin/desktop-updates ]] || return 1
      if grep -q "${4#--grep=}" "$RUNNER_TEMP/subject"; then echo selected; fi ;;
    ls-tree) if [[ $3 == v0.3.7 ]]; then echo scripts/dev-feed.sh; fi ;;
    show)
      case "$2" in
        refs/remotes/origin/desktop-updates:beta.json) cat "$RUNNER_TEMP/live" ;;
        selected:*) cat "$RUNNER_TEMP/${2#selected:}" ;;
        *) return 1 ;;
      esac ;;
    *) return 1 ;;
  esac
}
gh() {
  local dir=$RUNNER_TEMP
  echo "$*" >> "$dir/calls"
  case "$1 $2" in
    "release list") cat "$dir/newest" ;;
    "release view")
      if [[ $3 == --json ]]; then cat "$dir/stable"; return; fi
      jq -n --argjson draft "$(cat "$dir/draft")" --argjson assets "$(cat "$dir/metadata")" \
        '{isDraft:$draft, isPrerelease:true, targetCommitish:"abc123", publishedAt:"2026-01-01T12:00:00Z", assets:$assets}' ;;
    "release download") cp "$dir/assets/$5" "$7" ;;
    "api repos/sample/goofs/releases/generate-notes")
      [[ " $* " == *' tag_name=v0.3.7 '* && " $* " == *' target_commitish=abc123 '* ]] || return 1
      echo '{"body":"## What’s Changed\n* Button spacing in #105\n* Typo in #104\n* Build tools in #103\n\n**Full Changelog**: v0.3.6...v0.3.7"}' ;;
    "api repos/sample/goofs/releases?per_page=100") cat "$dir/inventory" ;;
    "release create"|"release upload")
      for file in Goofs-Factory-Beta.{exe,AppImage,bin} beta.json changelog.json SHA256SUMS; do
        jq -n --arg name "$file" --arg digest "sha256:$(sha256sum "$file" | cut -d' ' -f1)" \
          --argjson size "$(stat -c%s "$file")" '{name:$name,digest:$digest,size:$size,updatedAt:"2026-01-01T11:59:59Z"}'
      done | jq -s . > "$dir/metadata" ;;
    "release edit")
      if [[ "$*" == *--draft=false* ]]; then
        [[ "$*" == *'--prerelease --latest=false'* ]] || return 1
        echo false > "$dir/draft"
        echo v0.3.7 > "$dir/newest"
      fi ;;
    "api repos/sample/goofs/git/matching-refs/heads/desktop-updates")
      if [[ -s $dir/live ]]; then echo old; fi ;;
    "api repos/sample/goofs/contents/beta.json?ref=old") cat "$dir/live" ;;
    "api repos/sample/goofs/git/trees")
      cat > "$dir/tree"
      echo tree ;;
    "api repos/sample/goofs/git/commits")
      jq -er 'select(.tree == "tree" and (.parents == [] or .parents == ["old"])) | .message' > "$dir/subject" || return 1
      echo commit ;;
    "api repos/sample/goofs/git/refs"|"api -X")
      [[ "$*" == *'sha=commit'* ]] || return 1
      for path in beta.json assets.json; do
        jq -jer --arg path "$path" '.tree[] | select(.path == $path) | .content' "$dir/tree" > "$dir/$path" || return 1
      done
      cp "$dir/beta.json" "$dir/live" ;;
    *) return 1 ;;
  esac
}
export -f gh git

echo v0.3.6 > newest
ACTION=dev bash scripts/beta-version.sh
grep -qx 'previous=v0.3.6' output
grep -qx 'version=0.3.7' output
for attempt in create retry; do
  : > calls
  echo true > draft
  echo v0.3.6 > newest
  if [[ $attempt == create ]]; then
    echo '[]' > inventory
  else
    echo '[{"tag_name":"v0.3.7","draft":true,"target_commitish":"abc123"}]' > inventory
    echo '{"sequence":7}' > live
  fi
  bash scripts/publish-beta.sh
  if [[ $attempt == create ]]; then
    grep -q 'release create v0.3.7 .*--prerelease' calls
    grep -q 'ref=refs/heads/desktop-updates' calls
  else
    grep -q 'release upload v0.3.7' calls
    grep -q 'PATCH .*force=false' calls
  fi
  cmp live assets/beta.json
  grep -q 'Catch up after an update' release-notes.md
  grep -q 'Other bug fixes' release-notes.md
  grep -q 'Button spacing in #105' release-notes.md
  grep -q 'Typo in #104' release-notes.md
  grep -q 'Install:' release-notes.md
  if grep -Eq 'Fewer restarts|Что нового|Установка|Прочитать' release-notes.md; then exit 1; fi
  cmp "$root/e2e/fixtures/changelog.json" assets/changelog.json
  [[ $(grep -c 'Build tools in #103' release-notes.md) == 1 ]]
  grep -q 'Full Changelog' release-notes.md
done

: > output
ACTION=dev bash scripts/beta-version.sh
[[ ! -s output ]]
echo '{"sequence":7}' > live
ACTION=dev bash scripts/beta-version.sh
grep -qx 'sync=v0.3.7' output
cp metadata verified
draft=$(gh release view v0.3.7 --json targetCommitish,assets)
jq 'map(if .name == "Goofs-Factory-Beta.exe" then .size += 1 else . end)' verified > metadata
if bash scripts/dev-feed.sh v0.3.7 "$draft"; then exit 1; fi
jq 'map(if .name == "Goofs-Factory-Beta.bin" then .digest = ("sha256:" + ("a" * 64)) else . end)' verified > metadata
if bash scripts/dev-feed.sh v0.3.7; then exit 1; fi
jq 'map(if .name == "Goofs-Factory-Beta.exe" then .updatedAt = "2026-01-01T12:01:00Z" else . end)' verified > metadata
if bash scripts/dev-feed.sh v0.3.7; then exit 1; fi
grep -qx '{"sequence":7}' live
cp verified metadata
bash scripts/dev-feed.sh v0.3.7
cmp live assets/beta.json
echo '{"sequence":9,"release":{"version":"0.3.8"}}' > live
if bash scripts/dev-feed.sh v0.3.7; then exit 1; fi

# Promote a tested build behind dev. Only the release metadata and the stable PR range change.
echo v0.3.5 > stable
echo v0.3.8 > newest
cp live ahead
reject_promotion() {
  : > calls
  if bash scripts/publish-beta.sh promote v0.3.7 > rejection 2>&1; then exit 1; fi
  grep -Eq 'does not match the recorded dev build|Missing dev feed record' rejection || { cat rejection; exit 1; }
  if grep -Eq 'release (create|upload|edit)|/git/' calls; then exit 1; fi
  cmp live ahead
}
for file in Goofs-Factory-Beta.{bin,AppImage,exe} beta.json changelog.json SHA256SUMS; do
  jq --arg file "$file" 'map(if .name == $file then .digest = ("sha256:" + ("a" * 64)) else . end)' verified > metadata
  reject_promotion
done
jq 'map(if .name == "Goofs-Factory-Beta.bin" then .size += 1 else . end)' verified > metadata
reject_promotion
jq 'reverse' verified > metadata
jq '.sequence = 10' beta.json > assets/beta.json
reject_promotion
cp beta.json assets/beta.json
echo 'chore(updates): publish v0.3.70' > subject
reject_promotion
echo 'chore(updates): publish v0.3.7' > subject
: > calls
bash scripts/publish-beta.sh promote v0.3.7
cmp live ahead
grep -q 'previous_tag_name=v0.3.5' calls
grep -q 'release edit v0.3.7 --prerelease=false --latest' calls
grep -q 'Fewer restarts' release-notes.md
grep -q 'Catch up after an update' release-notes.md
[[ $(grep -c 'Other bug fixes' release-notes.md) == 1 ]]
[[ $(grep '^- \*\*' release-notes.md | tail -1) == *'Other bug fixes'* ]]
if grep -Eq 'release (create|upload)|/git/' calls; then exit 1; fi
echo v0.3.8 > stable
if bash scripts/publish-beta.sh promote v0.3.7; then exit 1; fi
echo 'Dev publication, feed recovery and promotion passed.'
