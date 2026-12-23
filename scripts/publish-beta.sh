#!/usr/bin/env bash
set -euo pipefail

tag="v${GOOFS_UPDATE_VERSION:?}"
repo="repos/${GITHUB_REPOSITORY:?}"
current() {
  if [[ $(gh api "$repo/git/ref/heads/master" --jq .object.sha) != "${GITHUB_SHA:?}" ]]; then
    echo "A newer commit is on master; skipping publication."
    exit 0
  fi
}
current
cd assets
files=(Goofs-Factory-Beta.exe Goofs-Factory-Beta.AppImage Goofs-Factory-Beta.bin beta.json)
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
  gh release upload "$tag" "${files[@]}" --clobber
else
  gh release create "$tag" --draft --target "$GITHUB_SHA" --title "Goofs Factory Beta $GOOFS_UPDATE_VERSION" \
    --notes 'Connect Twitch and redeem your invitation on first launch. Windows: run Goofs-Factory-Beta.exe. Linux x64: make Goofs-Factory-Beta.AppImage executable and run it. Existing installations update in the app. Crash and error reports default to On; change this in Settings → General.' \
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
