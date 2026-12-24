#!/usr/bin/env bash
set -euo pipefail

tag="v${GOOFS_UPDATE_VERSION:?}"
repo="repos/${GITHUB_REPOSITORY:?}"
current() {
  # Ship the tested daily snapshot even if another PR merged during compilation.
  local latest
  latest=$(gh release view --json tagName --jq .tagName)
  if [[ "$latest" != "${PREVIOUS_BETA:?}" ]]; then
    echo "Another release was published; skipping this snapshot."
    exit 0
  fi
}
current
notes="$RUNNER_TEMP/release-notes.md"
node scripts/release-notes.mjs assets/changelog.json "$GOOFS_UPDATE_VERSION" > "$notes"
gh api "$repo/releases/generate-notes" -f tag_name="$tag" \
  -f previous_tag_name="$PREVIOUS_BETA" -f target_commitish="$GITHUB_SHA" |
  jq -er '.body | strings | select(length > 0)' >> "$notes"
cd assets
files=(Goofs-Factory-Beta.exe Goofs-Factory-Beta.AppImage Goofs-Factory-Beta.bin beta.json changelog.json)
sha256sum "${files[@]}" > SHA256SUMS
files+=(SHA256SUMS)

# A tagged release is immutable here. Retry only an unpublished draft for this same commit.
releases=$(gh api "$repo/releases?per_page=100")
release=$(jq -c --arg tag "$tag" '.[] | select(.tag_name == $tag)' <<< "$releases")
if [[ -n $release ]]; then
  if [[ $(jq .draft <<< "$release") != true ]]; then
    echo "$tag is already published."
    exit 0
  fi
  jq -e --arg sha "$GITHUB_SHA" '.target_commitish == $sha' <<< "$release" >/dev/null
  gh release edit "$tag" --notes-file "$notes"
  gh release upload "$tag" "${files[@]}" --clobber
else
  gh release create "$tag" --draft --target "$GITHUB_SHA" --title "Goofs Factory Beta $GOOFS_UPDATE_VERSION" \
    --notes-file "$notes" \
    "${files[@]}"
fi

draft=$(gh release view "$tag" --json isDraft,targetCommitish,assets)
jq -e --arg sha "$GITHUB_SHA" --argjson count "${#files[@]}" \
  '.isDraft and .targetCommitish == $sha and (.assets | length) == $count' <<< "$draft" >/dev/null
for file in "${files[@]}"; do
  digest=$(sha256sum "$file" | cut -d' ' -f1)
  jq -e --arg file "$file" --arg hash "sha256:$digest" \
    'any(.assets[]; .name == $file and .digest == $hash)' <<< "$draft" >/dev/null
done
current
gh release edit "$tag" --draft=false --latest
