#!/usr/bin/env bash
#
# Vercel "Ignored Build Step" for this project. Vercel runs it from the
# project root (`apps/web`); exit 0 skips the build, exit 1 builds.
#
# Policy:
# - preview deployments are off, so every non-production run skips;
# - production builds when the diff since the last deployment touches anything
#   other than docs, skill files or QA case text;
# - a missing previous SHA or a failed diff builds, so a first deploy or a
#   shallow clone never skips by accident.
set -u

if [ "${VERCEL_ENV:-}" != "production" ]; then
  echo "skip: preview deployment"
  exit 0
fi

previous="${VERCEL_GIT_PREVIOUS_SHA:-}"
if [ -z "$previous" ]; then
  echo "build: no previous deployment"
  exit 1
fi

changed="$(git diff --name-only "$previous" "${VERCEL_GIT_COMMIT_SHA:-HEAD}" 2>/dev/null)" || {
  echo "build: diff unavailable"
  exit 1
}

if [ -z "$changed" ]; then
  echo "skip: no changes"
  exit 0
fi

if printf '%s\n' "$changed" | grep -qvE '^(docs/|\.agents/|qa/cases/|.*\.md$)'; then
  echo "build: code changes"
  exit 1
fi

echo "skip: docs only"
exit 0
