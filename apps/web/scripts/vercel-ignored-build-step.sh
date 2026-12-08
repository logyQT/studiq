#!/usr/bin/env bash
#
# Vercel "Ignored Build Step" for this project. Vercel runs it from the
# project root (`apps/web`); exit 0 skips the build, exit 1 builds.
#
# Policy:
# - preview deployments are skipped (and canceled) by this step; they still
#   count as deployments in Vercel's quota, but no build runs;
# - production builds when the diff since the last successful deployment
#   changes anything other than docs, skill files or QA case text;
# - a same-commit redeploy always builds, so env-var and build-setting changes
#   apply;
# - an unknown VERCEL_ENV, a missing previous SHA or an unavailable diff builds.
#
# `docs/`, `.agents/` and `qa/cases/` must stay build-inert: do not put runtime
# assets or imported content there. A diff older than Vercel's shallow clone
# fails, which builds rather than skipping.
set -u

case "${VERCEL_ENV:-}" in
  production) ;;
  preview)
    # Custom environments also report VERCEL_ENV=preview; this project has none.
    # If one is added, key this decision on VERCEL_TARGET_ENV instead.
    echo "skip: preview deployment"
    exit 0
    ;;
  *)
    echo "build: unknown VERCEL_ENV"
    exit 1
    ;;
esac

head="${VERCEL_GIT_COMMIT_SHA:-HEAD}"
previous="${VERCEL_GIT_PREVIOUS_SHA:-}"

if [ -z "$previous" ]; then
  echo "build: no previous deployment"
  exit 1
fi

# A redeploy of the live commit must build: the tree is not the only input, and
# an env-var or build-setting change is applied only by a new deployment.
if [ "$previous" = "$head" ]; then
  echo "build: same-commit redeploy"
  exit 1
fi

changed="$(git diff --name-only "$previous" "$head" 2>/dev/null)" || {
  echo "build: diff unavailable"
  exit 1
}

if [ -z "$changed" ]; then
  echo "build: empty diff"
  exit 1
fi

status=0
printf '%s\n' "$changed" | grep -qvE '^(docs/|\.agents/|qa/cases/|.*\.md$)' || status=$?

if [ "$status" -eq 1 ]; then
  echo "skip: docs only"
  exit 0
fi

if [ "$status" -eq 0 ]; then
  echo "build: code changes"
  exit 1
fi

echo "build: filter failed"
exit 1
