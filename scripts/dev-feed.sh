#!/usr/bin/env bash
set -euo pipefail

tag=${1:?}
[[ "$tag" =~ ^v0\.3\.[0-9]+$ ]]
repo="repos/${GITHUB_REPOSITORY:?}"
branch=desktop-updates
[[ $(gh release list --exclude-drafts --limit 1 --json tagName --jq '.[0].tagName') == "$tag" ]]
release=$(gh release view "$tag" --json isDraft,assets)
feed="$RUNNER_TEMP/dev.json"
gh release download "$tag" --pattern beta.json --output "$feed"
digest=$(sha256sum "$feed" | cut -d' ' -f1)
jq -e --arg digest "sha256:$digest" '(.isDraft | not) and any(.assets[]; .name == "beta.json" and .digest == $digest)' <<< "$release" >/dev/null
jq -e --arg version "${tag#v}" --arg base "https://github.com/$GITHUB_REPOSITORY/releases/download/$tag/" \
  --argjson published "$release" '
  .channel == "beta" and .release.version == $version and
  .sequence == (($version | split(".")[2] | tonumber) + 1) and
  (.release.targets | keys == ["linux-x86_64", "windows-x86_64"]) and
  all(.release.targets[]; . as $target | any($published.assets[];
    ($base + .name) == $target.url and .digest == ("sha256:" + $target.sha256) and .size == $target.size))
' "$feed" >/dev/null

# One fast-forward makes the complete manifest visible. An older publisher cannot replace a newer ref.
head=$(gh api "$repo/git/matching-refs/heads/$branch" --jq '.[] | select(.ref == "refs/heads/desktop-updates") | .object.sha')
if [[ -n "$head" ]]; then
  current=$(gh api "$repo/contents/beta.json?ref=$head" -H 'Accept: application/vnd.github.raw+json')
  if [[ "$current" == "$(cat "$feed")" ]]; then exit 0; fi
  jq -e --argjson old "$current" '.sequence > $old.sequence' "$feed" >/dev/null
fi
tree=$(jq -n --rawfile feed "$feed" '{tree:[{path:"beta.json",mode:"100644",type:"blob",content:$feed}]}' |
  gh api "$repo/git/trees" --input - --jq .sha)
commit=$(jq -n --arg tree "$tree" --arg head "$head" --arg tag "$tag" \
  '{message:("chore(updates): publish " + $tag),tree:$tree,parents:[$head | select(length > 0)]}' |
  gh api "$repo/git/commits" --input - --jq .sha)
if [[ -n "$head" ]]; then
  gh api -X PATCH "$repo/git/refs/heads/$branch" -f sha="$commit" -F force=false --silent
else
  gh api "$repo/git/refs" -f ref="refs/heads/$branch" -f sha="$commit" --silent
fi
