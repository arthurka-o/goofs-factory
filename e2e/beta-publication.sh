#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
RUNNER_TEMP=$(mktemp -d)
trap 'rm -rf "$RUNNER_TEMP"' EXIT
cd "$RUNNER_TEMP"
ln -s "$root/scripts" scripts
mkdir assets
cp "$root/e2e/fixtures/changelog.json" assets/
touch assets/Goofs-Factory-Beta.{exe,AppImage,bin} assets/beta.json
export GITHUB_REPOSITORY=sample/goofs GITHUB_SHA=abc123 PREVIOUS_BETA=v0.3.6 GOOFS_UPDATE_VERSION=0.3.7

# Stop at the draft boundary for both the first attempt and a retry.
gh() {
  case "$1 $2" in
    "release view") echo v0.3.6 ;;
    "api repos/sample/goofs/releases/generate-notes")
      for field in tag_name=v0.3.7 previous_tag_name=v0.3.6 target_commitish=abc123; do
        [[ " $* " == *" $field "* ]] || return 1
      done
      echo '{"body":"## What’s Changed\n* Build tools in #103\n\n**Full Changelog**: v0.3.6...v0.3.7"}' ;;
    "api repos/sample/goofs/releases?per_page=100") echo "$inventory" ;;
    "release create"|"release edit")
      [[ "$2" == "$expected" && " $* " == *" --notes-file $RUNNER_TEMP/release-notes.md "* ]] || exit 1
      exit 0 ;;
    *) return 1 ;;
  esac
}
for expected in create edit; do
  inventory='[]'
  if [[ "$expected" == edit ]]; then
    inventory='[{"tag_name":"v0.3.7","draft":true,"target_commitish":"abc123"}]'
  fi
  (source scripts/publish-beta.sh)
  grep -q 'Catch up after an update' release-notes.md
  grep -q 'Install:' release-notes.md
  if grep -Eq 'Что нового|Установка|Прочитать' release-notes.md; then exit 1; fi
  cmp "$root/e2e/fixtures/changelog.json" assets/changelog.json
  [[ $(grep -c 'Build tools in #103' release-notes.md) == 1 ]]
  grep -q 'Full Changelog' release-notes.md
done
