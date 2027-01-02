#!/usr/bin/env bash
# Says if issue-ready.sh would accept a draft once a person adds the label, before there is an issue.
# Usage: draft-ready.sh <title file> <body file>
#
# It runs the real script with a `gh` that answers with the draft, so the rules are only there, and
# nothing reaches GitHub. Its test is scripts/checks/issue-ready.test.ts
set -euo pipefail

[[ $# -eq 2 && -f "$1" && -s "$1" && -f "$2" && -s "$2" ]] || {
  echo "Usage: draft-ready.sh <title file> <body file>, neither of them empty" >&2
  exit 1
}
title=$(<"$1")
[[ "$title" =~ [^[:space:]] && "$title" != *$'\n'* ]] || {
  echo "Would be refused: the title has to be one line with text in it" >&2
  exit 1
}
command -v jq >/dev/null || {
  echo "Can't tell: jq is missing, see docs/agents/delivering.md" >&2
  exit 1
}

folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT

jq -n --rawfile title "$1" --rawfile body "$2" '
  { number: 1, title: ($title | rtrimstr("\n")), state: "open", body: $body,
    updated_at: "2000-01-01T00:00:00Z", labels: [{ name: "ready-for-dev" }] }' >"$folder/issue.json"
cat >"$folder/events.json" <<'JSON'
[{ "event": "labeled", "created_at": "2000-01-01T00:00:00Z", "label": { "name": "ready-for-dev" } }]
JSON
cat >"$folder/gh" <<'GH'
#!/bin/sh
case "$*" in
  *"/issues/1/events?"*) cat "$(dirname "$0")/events.json" ;;
  *) cat "$(dirname "$0")/issue.json" ;;
esac
GH
chmod +x "$folder/gh"

if answer=$(PATH="$folder:$PATH" bash "$(dirname "$0")/../deliver/issue-ready.sh" 1 2>&1); then
  echo "Would be ready, once a person reads it and adds ready-for-dev"
else
  # The number is made up, so it would only confuse
  printf 'Would be refused\n%s\n' "${answer#Not ready: #1$'\n'}" >&2
  exit 1
fi
