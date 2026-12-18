#!/usr/bin/env bash
set -euo pipefail

unverified() {
  echo "::error::Harness unverified. $1"
  echo "Harness unverified. $1" >> "$GITHUB_STEP_SUMMARY" || true
  exit 2
}

base=${1:-}
# A first push or manual dispatch has no previous tip. Do not silently
# substitute the last commit for a potentially multi-commit change.
if [[ -z "$base" || "$base" == 0000000000000000000000000000000000000000 ]]; then
  base="refs/remotes/origin/${DEFAULT_BRANCH:-main}"
fi
# verify compares from the merge base, which can be HEAD itself on main.
if ! ancestor=$(git merge-base HEAD "$base" 2>/dev/null) || [[ "$ancestor" == "$(git rev-parse HEAD)" ]]; then
  unverified "No usable comparison base. Fetch the previous tip or run against a branch with a distinct merge base."
fi
if [[ "$base" == refs/remotes/origin/* ]]; then
  base=$ancestor
fi

report="$RUNNER_TEMP/harness.json"
status=0
# Default verify lints changed JS/TS and runs the size and baseline ratchets.
# --ci would lint the entire tree, including unrelated legacy parser errors.
timeout -k 5s 120s node_modules/.bin/od-harness verify --base "$base" --format json \
  > "$report" 2> "$report.stderr" || status=$?

# Never interpret diagnostics or filenames as workflow commands.
token=$(node -p 'crypto.randomUUID()') || unverified "Node.js could not start."
echo "::stop-commands::$token"
cat "$report" "$report.stderr" || true
printf '\n::%s::\n' "$token"

# alpha.1 can fail before emitting JSON. Keep requiring a matching report
# for 0/1 with alpha.2's exit contract. Exit 2 never requires a report.
case "$status" in
  0)
    jq -se 'length == 1 and (.[0] | .exitCode == 0 and .ok == true)' "$report" >/dev/null ||
      unverified "od-harness returned an invalid success report. See the verification log."
    exit 0
    ;;
  1)
    jq -se 'length == 1 and (.[0] |
      .exitCode == 1 and .ok == false and
      any(.diagnostics[]; .severity != "notice" and (.kind | type == "string"))
    )' "$report" >/dev/null ||
      unverified "od-harness failed without a valid findings report. See the verification log."
    ;;
  2) unverified "od-harness could not complete verification (exit 2). See the verification log." ;;
  *) unverified "od-harness failed to start or finish (exit $status). See the verification log." ;;
esac

# One-time adoption of the debt already on main. Pin both Git blobs so
# even a single extra suppression cannot ride along with this transition.
baseline=oxlint-suppressions.json
if [[ $(git rev-parse "$base:$baseline") == 77a7f9bc63abe8aea91ccb3f0261989649304fdb &&
      $(git hash-object "$baseline") == 2683d2e35daad7a68cc45b0985876a4e976f7676 ]] &&
   jq -e 'all(.diagnostics[]; .severity == "notice" or .kind == "suppression-growth")' "$report" >/dev/null; then
  echo "Harness accepted the initial suppression snapshot for existing code." >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi

jq -r '
  def cell: gsub("[|`\r\n]"; " ") | "`\(.)`";
  # Grouped counts have no source location. The JSON reporter gives them line 1.
  def location: if .kind == "lint" and .column == null then "file-wide" else .line end;
  [.diagnostics[] | select(.severity != "notice")]
  | "### Harness (\(length) diagnostics)\n",
    "| Rule | File | Line |", "| --- | --- | ---: |",
    (.[:200][] | "| \((.rule // .kind) | cell) | \((.file | if . == "" then "(repository)" else . end) | cell) | \(location) |"),
    (if length > 200 then "\nShowing the first 200 diagnostics. See the log for the full report." else empty end)
' "$report" >> "$GITHUB_STEP_SUMMARY" || true
echo "::error::Harness found violations. Run npm run verify locally."
exit 1
