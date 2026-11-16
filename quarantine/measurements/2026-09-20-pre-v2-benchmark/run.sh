#!/usr/bin/env bash
# Runs the v1 codegen benchmark battery against the configured vendor.
#
# One `generate-web` per case, exactly the path a streamer would experience. The
# mechanical score for each case lives in its run directory; the human score
# (Beta.md rubric) is applied per case after the run completes.
#
#   ./quarantine/measurements/2026-09-20-pre-v2-benchmark/run.sh --tier A
#   ./quarantine/measurements/2026-09-20-pre-v2-benchmark/run.sh --tier B --case chat-driven-counter
#   ./quarantine/measurements/2026-09-20-pre-v2-benchmark/run.sh --tier B --tag v1-2026-09-20
#   ./quarantine/measurements/2026-09-20-pre-v2-benchmark/run.sh --tier A --timeout 180
#
# This spends real money. Tier A is ~$0.50 cold, Tier B is ~$2 cold, against
# MiniMax-M3 / DeepSeek-pro pricing.
#
# `--timeout` is a wall-clock ceiling per case, because the expensive case is the
# *failing* one: a model that narrates instead of calling `submit_answer` gets the
# full `stepCountIs(12)` and has been measured at 654s and 48k output tokens for a
# single case. A case that succeeds lands in 1-2 min, so a ceiling costs a real run
# nothing and bounds a broken one. The cost of the ceiling is that a killed case
# writes no `run.json` — which is itself the answer at `--attempts 1`, and leaves an
# orphan row at `outcome: null` in the dev DB.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
FIXTURE="$REPO_ROOT/quarantine/measurements/2026-09-20-pre-v2-benchmark/cases.ts"
cd "$REPO_ROOT"

TIER="A"
CASE_SLUG=""
TAG="$(date +%Y-%m-%d)"
OUT_DIR=""
ATTEMPTS=""
TIMEOUT="300"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --tier) TIER="$2"; shift 2 ;;
    --case) CASE_SLUG="$2"; shift 2 ;;
    --tag) TAG="$2"; shift 2 ;;
    --out) OUT_DIR="$2"; shift 2 ;;
    --attempts) ATTEMPTS="$2"; shift 2 ;;
    --timeout) TIMEOUT="$2"; shift 2 ;;
    *) echo "Unknown arg: $1"; exit 2 ;;
  esac
done

OUT_DIR="${OUT_DIR:-quarantine/measurements/2026-09-20-pre-v2-benchmark/runs/${TAG}}"
mkdir -p "$OUT_DIR"
# **Absolute, and this is a fix rather than tidying.** `pnpm --filter` runs
# `generate-web` with its cwd set to the *package* directory, so a relative
# `--out quarantine/measurements/...` resolved to `apps/runtime/quarantine/measurements/...` and wrote
# every bundle and `run.json` into the wrong tree. The 2026-09-21 v2 run is still
# split across two roots because of it: the logs this script redirects landed in
# the repo, the run output did not. Both copies are partial and neither is
# trustworthy on its own. Resolving against the repo root is the only place the
# two can agree.
OUT_DIR_ABS="$(cd "$OUT_DIR" && pwd)"

# Confirm we are pointed at a real vendor — running against the fixture proves
# nothing about the codegen path. LLM_PROVIDER is the same env var the runtime reads.
if [[ -z "${LLM_PROVIDER:-}" ]]; then
  echo "LLM_PROVIDER is unset. Set it (e.g. 'minimax') before running."
  exit 1
fi

echo "vendor=${LLM_PROVIDER} model=${LLM_MODEL:-<vendor default>} tier=${TIER} tag=${TAG}"
echo "writing to ${OUT_DIR}/"
echo

# Extract the description text per slug from cases.ts. Keeping the fixture as a
# .ts file (so future cases can be typed) but driving it with a tiny node one-liner
# keeps the runner shell-native and matches how the existing scripts are invoked.
descriptions_json="$(node --input-type=module -e "
  import('${FIXTURE}').then(({ TIER_A, TIER_B, ALL }) => {
    const tier = process.argv[1];
    const slug = process.argv[2];
    const cases = slug ? ALL.filter((c) => c.slug === slug) : (tier === 'A' ? TIER_A : TIER_B);
    process.stdout.write(JSON.stringify(cases.map((c) => ({ slug: c.slug, description: c.description }))));
  });
" "$TIER" "$CASE_SLUG")"

# Emit one `slug<TAB>encoded_description` row per case. Defined once and used twice —
# once to count, once to iterate — because two copies of this is how the count and the
# loop drift apart and the summary starts describing a run that did not happen.
read -r -d '' NODE_ROWS <<'ROWS' || true
let s = "";
process.stdin.on("data", (c) => (s += c));
process.stdin.on("end", () => {
  for (const c of JSON.parse(s)) {
    process.stdout.write(c.slug + "\t" + encodeURIComponent(c.description) + "\n");
  }
});
ROWS

rows_of() { node -e "$NODE_ROWS"; }

count=$(rows_of <<<"$descriptions_json" | wc -l | tr -d ' ')

echo "$count case(s). This is real money."
echo

fail=0
timed_out=0
# Iterate over the JSON via newline-separated `slug\tencoded_description` rows, which keeps
# arbitrary descriptions (apostrophes, quotes, dollars) out of bash string interpolation —
# the previous version interpolated the URL-encoded description into a single-quoted
# node -e argument and broke on the first apostrophe it saw.
#
# **Process substitution, not a pipe, and that is a fix.** The right-hand side of a pipe is
# a subshell, so every `fail=$((fail + 1))` in the loop body was thrown away with it: the
# closing "N of M run(s) failed" line printed 0 no matter what happened, and the
# `exit 1` on failure could not fire. The runner reported success unconditionally. Every
# score anyone read off this script's own summary was a constant, not a measurement.
while IFS=$'\t' read -r slug encoded_desc; do
  if [[ -z "$slug" ]]; then continue; fi
  # Decode via stdin so the description never lands in a shell-interpreted string.
  desc="$(printf '%s' "$encoded_desc" | node -e 'let s="";process.stdin.on("data",(c)=>s+=c);process.stdin.on("end",()=>process.stdout.write(decodeURIComponent(s)));')"
  case_dir="${OUT_DIR_ABS}/${slug}"
  mkdir -p "$case_dir"

  echo "=== ${slug} ==="
  attempts_args=()
  if [[ -n "$ATTEMPTS" ]]; then
    attempts_args=(--attempts "$ATTEMPTS")
  fi
  # `timeout` rather than an internal cap, so the ceiling applies to the whole case
  # (triage, drafting, every round) and not just to one model call. Exit 124 is
  # `timeout`'s own code and means the ceiling was hit, which is a different fact
  # from the case failing — counted separately below so a truncated run is never
  # read as a converged one.
  set +e
  printf '%s' "$desc" | timeout --signal=TERM --kill-after=15 "${TIMEOUT}" \
    pnpm --filter @goofs/runtime generate-web - --out "$case_dir" \
    "${attempts_args[@]}" \
    > "$case_dir/run.log" 2>&1
  status=$?
  set -e
  if [[ $status -eq 0 ]]; then
    echo "  ok"
  elif [[ $status -eq 124 || $status -eq 137 ]]; then
    echo "  hit the ${TIMEOUT}s ceiling — not converged, no run.json"
    fail=$((fail + 1))
    timed_out=$((timed_out + 1))
  else
    echo "  exit $status — see $case_dir/run.log"
    fail=$((fail + 1))
  fi
done < <(rows_of <<<"$descriptions_json")

echo
if [[ $timed_out -gt 0 ]]; then
  echo "Done. ${fail} of ${count} run(s) failed (${timed_out} hit the ${TIMEOUT}s ceiling). Score each ${OUT_DIR}/<slug>/ with the beta rubric."
else
  echo "Done. ${fail} of ${count} run(s) failed. Score each ${OUT_DIR}/<slug>/ with the beta rubric."
fi
echo "A case with no run.json did not converge — that is a result, not a gap in the run."

if [[ $fail -gt 0 ]]; then
  exit 1
fi
