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

BASE_BRANCH=${BASE_BRANCH:-main}

usage() {
  {
    echo "usage: $0 <pr> [<pr> ...]"
    echo "  PRs in landing order, bottom first (bottom base: $BASE_BRANCH)"
  } >&2
  exit 2
}

fail() { # fail <pr> <condition>
  printf 'stack-check: #%s: %s\n' "$1" "$2" >&2
  exit 1
}

[ $# -ge 1 ] || usage

for arg in "$@"; do
  case "$arg" in
    '' | *[!0-9]*) usage ;;
    -*) usage ;;
  esac
done

prev_pr=''
prev_branch=''
prev_sha=''

for pr in "$@"; do
  meta=$(gh pr view "$pr" --json baseRefName,headRefName,headRefOid,reviewDecision,latestReviews 2>/dev/null) \
    || fail "$pr" "could not read the PR from gh"

  base=$(jq -r '.baseRefName // empty' <<<"$meta")
  head=$(jq -r '.headRefName // empty' <<<"$meta")
  sha=$(jq -r '.headRefOid // empty' <<<"$meta")
  decision=$(jq -r '.reviewDecision // empty' <<<"$meta")
  if [ -z "$base" ] || [ -z "$head" ] || [ -z "$sha" ]; then
    fail "$pr" "gh returned no base branch, head branch or head sha"
  fi

  # 1. The base is the branch this PR stacks on: `main` at the bottom, the
  # previous PR's head above it.
  want=$BASE_BRANCH
  if [ -n "$prev_branch" ]; then want=$prev_branch; fi
  if [ "$base" != "$want" ]; then
    if [ -n "$prev_pr" ]; then
      fail "$pr" "base is '$base', expected '$want' (the head of #$prev_pr)"
    fi
    fail "$pr" "base is '$base', expected '$want'"
  fi

  # 2. The head below is an ancestor of this head. The shas come from `gh`; the
  # fetch makes them present even when no local branch carries them.
  git fetch --quiet origin "$head" || fail "$pr" "could not fetch '$head' from origin"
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
  # covers the default branch and no other base has a required set. A failed or
  # still-running non-required leg blocks the stack too: the queue waits for it
  # as well, so a report of "green" must not hide it.
  if [ "$base" = "$BASE_BRANCH" ]; then
    checks=$(gh pr checks "$pr" --json name,state 2>/dev/null || true)
    jq -e 'type == "array"' >/dev/null 2>&1 <<<"$checks" \
      || fail "$pr" "could not read checks from gh"

    count=$(jq 'length' <<<"$checks")
    if [ "$count" -eq 0 ]; then fail "$pr" "no checks reported at head ${sha:0:8}"; fi

    broken=$(jq -r '[.[] | select(.state == "FAILURE" or .state == "CANCELLED" or .state == "TIMED_OUT" or .state == "ERROR") | .name] | join(", ")' <<<"$checks")
    if [ -n "$broken" ]; then
      fail "$pr" "check failed at head ${sha:0:8}: $broken"
    fi

    pending=$(jq '[.[] | select(.state == "IN_PROGRESS" or .state == "QUEUED" or .state == "PENDING" or .state == "WAITING" or .state == "EXPECTED")] | length' <<<"$checks")
    if [ "$pending" -ne 0 ]; then
      fail "$pr" "$pending check(s) still running at head ${sha:0:8}"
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
