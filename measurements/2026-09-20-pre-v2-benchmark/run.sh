#!/usr/bin/env bash
# Runs the v1 codegen benchmark battery against the configured vendor.
#
# One `generate-web` per case, exactly the path a streamer would experience. The
# mechanical score for each case lives in its run directory; the human score
# (Beta.md rubric) is applied per case after the run completes.
#
#   ./measurements/2026-09-20-pre-v2-benchmark/run.sh --tier A
#   ./measurements/2026-09-20-pre-v2-benchmark/run.sh --tier B --case chat-driven-counter
#   ./measurements/2026-09-20-pre-v2-benchmark/run.sh --tier B --tag v1-2026-09-20
#
# This spends real money. Tier A is ~$0.50 cold, Tier B is ~$2 cold, against
# MiniMax-M3 / DeepSeek-pro pricing.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FIXTURE="$REPO_ROOT/measurements/2026-09-20-pre-v2-benchmark/cases.ts"
cd "$REPO_ROOT"

TIER="A"
CASE_SLUG=""
TAG="$(date +%Y-%m-%d)"
OUT_DIR=""
ATTEMPTS=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --tier) TIER="$2"; shift 2 ;;
    --case) CASE_SLUG="$2"; shift 2 ;;
    --tag) TAG="$2"; shift 2 ;;
    --out) OUT_DIR="$2"; shift 2 ;;
    --attempts) ATTEMPTS="$2"; shift 2 ;;
    *) echo "Unknown arg: $1"; exit 2 ;;
  esac
done

OUT_DIR="${OUT_DIR:-measurements/2026-09-20-pre-v2-benchmark/runs/${TAG}}"
mkdir -p "$OUT_DIR"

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

count=$(echo "$descriptions_json" | node -e 'let s=""; process.stdin.on("data",(c)=>s+=c); process.stdin.on("end",()=>process.stdout.write(String(JSON.parse(s).length)));')

echo "$count case(s). This is real money."
echo

fail=0
# Iterate over the JSON via newline-separated `slug\tencoded_description` rows, which keeps
# arbitrary descriptions (apostrophes, quotes, dollars) out of bash string interpolation —
# the previous version interpolated the URL-encoded description into a single-quoted
# node -e argument and broke on the first apostrophe it saw.
echo "$descriptions_json" | node -e '
  let s = "";
  process.stdin.on("data", (c) => (s += c));
  process.stdin.on("end", () => {
    for (const c of JSON.parse(s)) {
      process.stdout.write(c.slug + "\t" + encodeURIComponent(c.description) + "\n");
    }
  });
' | while IFS=$'\t' read -r slug encoded_desc; do
  if [[ -z "$slug" ]]; then continue; fi
  # Decode via stdin so the description never lands in a shell-interpreted string.
  desc="$(printf '%s' "$encoded_desc" | node -e 'let s="";process.stdin.on("data",(c)=>s+=c);process.stdin.on("end",()=>process.stdout.write(decodeURIComponent(s)));')"
  case_dir="${OUT_DIR}/${slug}"
  mkdir -p "$case_dir"

  echo "=== ${slug} ==="
  attempts_args=()
  if [[ -n "$ATTEMPTS" ]]; then
    attempts_args=(--attempts "$ATTEMPTS")
  fi
  if printf '%s' "$desc" | pnpm --filter @goofs/runtime generate-web - --out "$case_dir" \
    "${attempts_args[@]}" \
    > "$case_dir/run.log" 2>&1; then
    echo "  ok"
  else
    echo "  exit $? — see $case_dir/run.log"
    fail=$((fail + 1))
  fi
done

echo
echo "Done. ${fail} of ${count} run(s) failed (non-zero exit). Score each ${OUT_DIR}/<slug>/ with the Beta.md rubric."

if [[ $fail -gt 0 ]]; then
  exit 1
fi
