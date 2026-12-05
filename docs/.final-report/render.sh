#!/usr/bin/env bash
# Render the report. Personal data comes only from the environment.
#
#   REPORT_SUPERVISOR        supervisor name
#   REPORT_SUPERVISOR_TITLE  supervisor academic title
#   REPORT_MEMBERS           JSON array of {name,index,role,tasks}
#
# With unset variables the document renders placeholders ("—").
set -euo pipefail

cd "$(dirname "$0")"

exec typst compile \
  --input supervisor="${REPORT_SUPERVISOR:-}" \
  --input supervisorTitle="${REPORT_SUPERVISOR_TITLE:-}" \
  --input members="${REPORT_MEMBERS:-[]}" \
  raport.typ "$@"
