#!/usr/bin/env bash
# Says `tested=yes` when the files of this push to main are exactly those of
# the pull request it came from, and every job of that request's check run
# passed: the same checks on the same files would only say the same again.
# Anything else, also a question GitHub does not answer, says `tested=no`.
set -euo pipefail
repo=${GITHUB_REPOSITORY:?} sha=${GITHUB_SHA:?}

answer() { printf 'tested=%s\n' "$1" >> "${GITHUB_OUTPUT:-/dev/stdout}"; printf '%s\n' "$2"; exit 0; }
trap 'answer no "GitHub did not answer: everything runs."' ERR

[[ "${GITHUB_EVENT_NAME:-}" == push ]] || answer no "Not a push to main: everything runs."
commit=$(gh api "repos/$repo/commits/$sha" --jq '{tree: .commit.tree.sha, files: [.files[].filename]}')
tree=$(jq -r .tree <<<"$commit")
# A run on main leaves the build caches that pull requests start from.
if jq -e '(.files | length >= 300) or any(.files[]; test("(^|/)(Cargo\\.lock|package-lock\\.json|rust-toolchain[^/]*)$|^\\.github/"))' <<<"$commit" >/dev/null; then
  answer no "Dependencies or the checks themselves changed: everything runs."
fi
heads=$(gh api "repos/$repo/commits/$sha/pulls" --jq '.[] | select(.merged_at != null) | .head.sha')
for head in $heads; do
  [[ "$(gh api "repos/$repo/git/commits/$head" --jq .tree.sha)" == "$tree" ]] || continue
  runs=$(gh api "repos/$repo/actions/workflows/check.yml/runs?head_sha=$head&event=pull_request&status=success&per_page=10" --jq '.workflow_runs[].id')
  for run in $runs; do
    missed=$(gh api "repos/$repo/actions/runs/$run/jobs?per_page=100" --jq '[.jobs[] | select(.conclusion != "success")] | length')
    [[ "$missed" == 0 ]] && answer yes "The same files passed in run $run."
  done
done
answer no "These files have not passed yet: everything runs."
