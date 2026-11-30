#!/usr/bin/env bash
# Pre-flight check over an ordered PR stack, bottom-up.
#
# GitHub reports "Blocked by a downstack pull request" for any PR whose base is
# the head of an open PR, and that message does not prove the branch misses its
# base. `merge-queue.sh` lands PRs that target `main` only, so nothing catches a
# stack whose upper branch was cut before its parent's last push. This check
# reads the state `gh` reports and the commits `origin` holds, and stops before
# the first merge moves `main`.
#
# Usage:
#   bun run stack:check -- <pr> [<pr> ...]   # PRs in landing order, bottom first
#
# Exit codes: 0 every condition holds, 1 a condition failed, 2 bad usage.
set -euo pipefail

usage() {
  {
    echo "usage: $0 <pr> [<pr> ...]"
    echo "  PRs in landing order, bottom first (bottom base: main)"
  } >&2
  exit 2
}

fail() { # fail <pr> <condition>
  printf 'stack-check: #%s: %s\n' "$1" "$2" >&2
  exit 1
}

# The first line of a captured stderr file, so a gh or git reason reaches the
# message without turning it into a paragraph.
first_line() { head -n 1 "$1" 2>/dev/null || true; }

[ $# -ge 1 ] || usage

for arg in "$@"; do
  case "$arg" in
    '' | *[!0-9]*) usage ;;
  esac
done

prev_pr=''
prev_branch=''
prev_sha=''

for pr in "$@"; do
  stderr_file=$(mktemp)
  if ! meta=$(gh pr view "$pr" --json baseRefName,headRefName,headRefOid,reviewDecision,latestReviews 2>"$stderr_file"); then
    reason=$(first_line "$stderr_file")
    rm -f "$stderr_file"
    fail "$pr" "could not read the PR from gh${reason:+: $reason}"
  fi
  rm -f "$stderr_file"
  # A warning line before the JSON would make every later jq call exit 4 under
  # `set -e`; validate once and report a condition instead. An empty payload is
  # not a valid answer either: jq accepts empty input and prints nothing.
  if [ -z "$meta" ] || ! jq -e 'type == "object"' >/dev/null 2>&1 <<<"$meta"; then
    fail "$pr" "could not read the PR from gh"
  fi

  base=$(jq -r '.baseRefName // empty' <<<"$meta")
  head=$(jq -r '.headRefName // empty' <<<"$meta")
  sha=$(jq -r '.headRefOid // empty' <<<"$meta")
  decision=$(jq -r '.reviewDecision // empty' <<<"$meta")
  if [ -z "$base" ] || [ -z "$head" ] || [ -z "$sha" ]; then
    fail "$pr" "gh returned no base branch, head branch or head sha"
  fi

  # 1. The base is the branch this PR stacks on: `main` at the bottom, the
  # previous PR's head above it.
  want=main
  if [ -n "$prev_branch" ]; then want=$prev_branch; fi
  if [ "$base" != "$want" ]; then
    if [ -n "$prev_pr" ]; then
      fail "$pr" "base is '$base', expected '$want' (the head of #$prev_pr)"
    fi
    fail "$pr" "base is '$base', expected '$want'"
  fi

  # 2. The head below is an ancestor of this head. The shas come from `gh`; the
  # fetch makes them present even when no local branch carries them.
  stderr_file=$(mktemp)
  if ! git fetch --quiet origin "$head" 2>"$stderr_file"; then
    reason=$(first_line "$stderr_file")
    rm -f "$stderr_file"
    fail "$pr" "could not fetch '$head' from origin (branch deleted after merge?)${reason:+: $reason}"
  fi
  rm -f "$stderr_file"
  if [ -n "$prev_sha" ]; then
    status=0
    git merge-base --is-ancestor "$prev_sha" "$sha" || status=$?
    case "$status" in
      0) ;;
      1) fail "$pr" "'$prev_branch' (${prev_sha:0:8}) is not an ancestor of '$head' (${sha:0:8})" ;;
      *) fail "$pr" "could not compare ${prev_sha:0:8} with ${sha:0:8}; gh and origin disagree" ;;
    esac
  fi

  # 3. Status checks block a merge into `main` only, because the `main` ruleset
  # covers the default branch and no other base has a required set. The decision
  # reads `bucket`, not `state`: GitHub adds states (STARTUP_FAILURE,
  # ACTION_REQUIRED, STALE, REQUESTED), and a list of known states lets an
  # unknown one read as green.
  if [ "$base" = main ]; then
    stderr_file=$(mktemp)
    checks=$(gh pr checks "$pr" --json name,state,bucket 2>"$stderr_file" || true)
    reason=$(first_line "$stderr_file")
    rm -f "$stderr_file"
    if [ -z "$checks" ] || ! jq -e 'type == "array"' >/dev/null 2>&1 <<<"$checks"; then
      fail "$pr" "could not read checks from gh${reason:+: $reason}"
    fi

    count=$(jq 'length' <<<"$checks")
    if [ "$count" -eq 0 ]; then fail "$pr" "no checks reported at head ${sha:0:8}"; fi

    broken=$(jq -r '[.[] | select(.bucket == "fail" or .bucket == "cancel") | .name] | join(", ")' <<<"$checks")
    if [ -n "$broken" ]; then
      fail "$pr" "check failed at head ${sha:0:8}: $broken"
    fi

    notgreen=$(jq -r '[.[] | select(.bucket != "pass" and .bucket != "skipping") | "\(.name) (\(.bucket // "unknown"))"] | join(", ")' <<<"$checks")
    if [ -n "$notgreen" ]; then
      notgreen_count=$(jq '[.[] | select(.bucket != "pass" and .bucket != "skipping")] | length' <<<"$checks")
      fail "$pr" "$notgreen_count check(s) not green at head ${sha:0:8}: $notgreen"
    fi
  fi

  # 4. GitHub can keep `APPROVED` after a push when stale approvals are not
  # dismissed, so an approval counts only for the commit it was given at.
  if [ "$decision" = "CHANGES_REQUESTED" ]; then
    fail "$pr" "review: changes requested at head ${sha:0:8}"
  fi
  approved=$(jq --arg sha "$sha" '[(.latestReviews // [])[] | select(.state == "APPROVED" and .commit.oid == $sha)] | length' <<<"$meta")
  if [ "$decision" = "APPROVED" ] && [ "$approved" -eq 0 ]; then
    older=$(jq -r '[(.latestReviews // [])[] | select(.state == "APPROVED") | (.commit.oid // "")[0:8]] | unique | join(", ")' <<<"$meta")
    fail "$pr" "approval is for ${older:-an earlier commit}, not for head ${sha:0:8}"
  fi

  printf '#%s ok: %s -> %s\n' "$pr" "$head" "$base"
  prev_pr=$pr
  prev_branch=$head
  prev_sha=$sha
done

exit 0
