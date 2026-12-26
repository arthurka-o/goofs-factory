#!/usr/bin/env bash
set -euo pipefail

repo="repos/${GITHUB_REPOSITORY:?}"
files=(Goofs-Factory-Beta.exe Goofs-Factory-Beta.AppImage Goofs-Factory-Beta.bin beta.json changelog.json)
notes="$RUNNER_TEMP/release-notes.md"
write_notes() {
  node scripts/release-notes.mjs "$1" "${tag#v}" "${previous#v}" > "$notes"
  gh api "$repo/releases/generate-notes" -f tag_name="$tag" \
    -f previous_tag_name="$previous" -f target_commitish="$sha" |
    jq -er '.body | strings | select(length > 0)' >> "$notes"
}

if [[ ${1:-} == promote ]]; then
  tag=${2:?Select an existing dev tag}
  previous=$(gh release view --json tagName --jq .tagName)
  [[ "$tag" =~ ^v0\.3\.[0-9]+$ && "$previous" =~ ^v0\.3\.[0-9]+$ ]]
  sha=$(git rev-parse "$tag^{commit}")
  git merge-base --is-ancestor "$previous" "$sha"
  git merge-base --is-ancestor "$sha" HEAD
  # The first promotion moves existing installations from Latest onto the dev feed.
  feed=$(git show refs/remotes/origin/desktop-updates:beta.json)
  jq -e --arg version "${tag#v}" --arg previous "${previous#v}" '
    def patch: split(".")[2] | tonumber;
    ($previous | patch) < ($version | patch) and ($version | patch) <= (.release.version | patch)
  ' <<< "$feed" >/dev/null
  release=$(gh release view "$tag" --json isDraft,isPrerelease,targetCommitish,assets)
  record=$(git rev-list --first-parent -1 --grep="^chore(updates): publish ${tag//./[.]}$" refs/remotes/origin/desktop-updates)
  [[ -n "$record" ]] || { echo "Missing dev feed record for $tag" >&2; exit 1; }
  receipt=$(git show "$record:assets.json")
  # Older recorded builds shipped without a checker.
  if jq -e 'any(.assets[]; .name == "overlay-checker-sources.tar")' <<<"$receipt" >/dev/null; then
    files+=(overlay-checker-sources.tar)
  fi
  manifest="$RUNNER_TEMP/selected.json"
  gh release download "$tag" --pattern beta.json --output "$manifest"
  git show "$record:beta.json" | cmp -s - "$manifest" || {
    echo "Manifest for $tag does not match the recorded dev build" >&2
    exit 1
  }
  history="$RUNNER_TEMP/changelog.json"
  gh release download "$tag" --pattern changelog.json --output "$history"
  digest=$(sha256sum "$history" | cut -d' ' -f1)
  jq -e --arg sha "$sha" --arg digest "sha256:$digest" --argjson receipt "$receipt" --args '
    .isPrerelease and (.isDraft | not) and .targetCommitish == $sha and
    $receipt.targetCommitish == $sha and
    ([.assets[] | {name, digest, size}] | sort_by(.name)) == $receipt.assets and
    any(.assets[]; .name == "changelog.json" and .digest == $digest) and
    ([.assets[].name] | sort) == ($ARGS.positional | sort)
  ' "${files[@]}" SHA256SUMS <<< "$release" >/dev/null || {
    echo "Release $tag does not match the recorded dev build" >&2
    exit 1
  }
  write_notes "$history"
  gh release edit "$tag" --prerelease=false --latest --title "Goofs Factory Beta ${tag#v}" --notes-file "$notes"
  exit 0
fi

tag="v${GOOFS_UPDATE_VERSION:?}"
previous=${PREVIOUS_BETA:?}
sha=${GITHUB_SHA:?}
current() {
  local latest
  latest=$(gh release list --exclude-drafts --limit 1 --json tagName --jq '.[0].tagName')
  if [[ "$latest" != "$previous" ]]; then
    echo "Another release was published; skipping this snapshot."
    exit 0
  fi
}
current
write_notes assets/changelog.json
cd assets
files+=(overlay-checker-sources.tar)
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
  gh release create "$tag" --draft --target "$GITHUB_SHA" --prerelease --title "Goofs Factory Dev $GOOFS_UPDATE_VERSION" \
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
gh release edit "$tag" --draft=false --prerelease --latest=false
cd ..
bash scripts/dev-feed.sh "$tag" "$draft"
