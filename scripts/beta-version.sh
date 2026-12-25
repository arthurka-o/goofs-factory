#!/usr/bin/env bash
set -euo pipefail

case "$ACTION" in
  promote) exit 0 ;;
  check|dev) ;;
  *) exit 1 ;;
esac
if [[ "$ACTION" == dev ]]; then
  previous=$(gh release list --exclude-drafts --limit 1 --json tagName --jq '.[0].tagName')
  [[ "$previous" =~ ^v0\.3\.[0-9]+$ ]]
  git merge-base --is-ancestor "$previous" HEAD

  # Recover a published tag whose feed write failed, without signing or building again.
  if [[ -n $(git ls-tree --name-only "$previous" -- scripts/dev-feed.sh) ]]; then
    feed=$(git show refs/remotes/origin/desktop-updates:beta.json 2>/dev/null || echo '{}')
    if [[ $(jq -r '.release.version' <<< "$feed") != "${previous#v}" ]]; then
      echo "sync=$previous" >> "$GITHUB_OUTPUT"
      exit 0
    fi
  fi
  if [[ $(git rev-parse "$previous^{commit}") == "$GITHUB_SHA" ]]; then
    echo 'No new commits since the last desktop build.'
    exit 0
  fi
  echo "previous=$previous" >> "$GITHUB_OUTPUT"
fi

# First-parent distance keeps reruns on the same version and ignores merged branch size.
base=444f62e093bdc9533e2999c87611d1c744991bb7
git merge-base --is-ancestor "$base" HEAD
echo "version=0.3.$((3 + $(git rev-list --first-parent --count "$base..HEAD")))" >> "$GITHUB_OUTPUT"
