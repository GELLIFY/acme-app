#!/usr/bin/env bash
# Says if /deliver may take an issue. Usage: issue-ready.sh <issue number>
#
# The label means "a person read this". So it stops counting when the title or the body changes
# later, or when the body hides text that GitHub doesn't show but agents read.
# Its test is scripts/checks/issue-ready.test.ts
# shellcheck disable=SC2016 # The dollars in single quotes belong to GraphQL and jq
set -euo pipefail
trap 'echo "Not ready: GitHub gave an unexpected answer" >&2; exit 1' ERR

[[ $# -eq 1 && "$1" =~ ^[1-9][0-9]*$ ]] || {
  echo "Usage: issue-ready.sh <issue number>" >&2
  exit 1
}
command -v jq >/dev/null || {
  echo "Not ready: jq is missing, see docs/agents/delivering.md" >&2
  exit 1
}
cd "$(dirname "$0")/../../.."

issue=$(gh api graphql -F owner='{owner}' -F repo='{repo}' -F number="$1" -f query='
  query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      issue(number: $number) {
        number title state body lastEditedAt
        labels(first: 100) { nodes { name } }
        timelineItems(last: 100, itemTypes: [LABELED_EVENT, RENAMED_TITLE_EVENT]) {
          nodes {
            __typename
            ... on LabeledEvent { createdAt label { name } }
            ... on RenamedTitleEvent { createdAt }
          }
        }
      }
    }
  }')

# The times are ISO 8601 in UTC, so they sort as text. The same second counts as later
answer=$(jq -rn --rawfile template .github/ISSUE_TEMPLATE/change.md '
  def lines: gsub("\r"; "");
  input.data.repository.issue as $issue
  | ($issue.body | lines) as $body
  | ([$issue.timelineItems.nodes[] | select(.label.name == "ready-for-dev") | .createdAt] | max)
    as $labeled
  | ([$issue.lastEditedAt, ($issue.timelineItems.nodes[]
      | select(.__typename == "RenamedTitleEvent") | .createdAt)] | max) as $edited
  | (reduce ($template | lines | scan("<!--(?:(?!-->)[\\s\\S])*-->")) as $comment
      ($body; split($comment) | join(""))) as $text
  # What is under a heading, without the empty bullets of the template
  | def section($name):
      [foreach ($text | split("\n")[]) as $line ({};
        if $line | test("^##? ") then { inside: ($line | test("^## +\($name) *$"; "i")) }
        else .text = $line end;
        if .inside and .text then .text else empty end)
      | select(test("^[-*\\s]*(\\[[ xX]?\\])?\\s*$") | not)];
  [ (if $issue.state != "OPEN" then "it is not open" else empty end),
    (if any($issue.labels.nodes[]; .name == "ready-for-dev") | not
      then "it has no ready-for-dev label"
      elif $labeled == null then "GitHub does not say when the label was added. Remove it and add it back"
      elif $edited != null and $edited >= $labeled
      then "its title or body changed after the label. Read it again, then remove the label and add it back"
      else empty end),
    (if $text | test("<[!?]|</[^A-Za-z]")
      then "its body has an HTML comment, which the page does not show, that is not from the template"
      else empty end),
    # Not the joiners and the variation selectors that emoji use
    (if ($issue.title + $text) | test("[\\x{200B}\\x{2060}-\\x{2064}\\x{202A}-\\x{202E}\\x{2066}-\\x{2069}\\x{FE00}-\\x{FE0D}\\x{E0000}-\\x{E007F}\\x{E0100}-\\x{E01EF}]")
      then "its title or body has invisible characters. Retype that part"
      else empty end),
    ("Goal", "Scope", "Out of scope", "Done when"
      | select(section(.) == []) | "the section \(.) is missing or empty"),
    (section("Done when")
      | if . != [] and all(.[]; test("^[-*\\s]*(\\[[ xX]?\\])?\\s*`?pnpm check`?( passes)?\\.?\\s*$"))
        then "Done when has nothing besides pnpm check" else empty end)
  ]
  | if . == [] then "ready" else map("  - " + .) | join("\n") end' <<<"$issue")

if [ "$answer" != ready ]; then
  printf 'Not ready: #%s\n%s\n' "$1" "$answer" >&2
  exit 1
fi
echo "Ready: #$1"
