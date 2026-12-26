#!/usr/bin/env bash
set -euo pipefail

[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RUNNER_OS:-} == Linux ]]
sudo apt-get update
sudo apt-get install -y --no-install-recommends bubblewrap unzip libgtk-3-0t64 libgbm1 libnss3 libcups2t64 "$@"

probe() { /usr/bin/bwrap --unshare-all --ro-bind / / -- /usr/bin/true; }
if ! probe; then
  # Ubuntu 24.04 restricts user namespaces. Grant them only to the runner's Bubblewrap.
  sudo apparmor_parser -r <<'PROFILE'
abi <abi/4.0>,
profile goofs-ci-bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
}
PROFILE
  probe
fi
