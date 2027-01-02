#!/usr/bin/env bash
# Says if /deliver may take an issue. Usage: issue-ready.sh <issue number>
#
# The label means "a person read this". So it stops counting when the issue changes later, or when
# the body hides text that GitHub doesn't show but agents read.
# It uses only GitHub's REST API, because cloud sessions refuse GraphQL. REST says when an issue last
# changed, not what changed, so a comment or a linked pull request after the label refuses too. That
# is why /deliver runs it once, before there is a pull request.
# Its test is scripts/checks/issue-ready.test.ts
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

# The events first: a change between the two answers then counts as later than the label.
# gh fills in {owner} and {repo} from the folder it runs in
events=$(gh api --paginate "repos/{owner}/{repo}/issues/$1/events?per_page=100")
issue=$(gh api "repos/{owner}/{repo}/issues/$1")

# The times are ISO 8601 in UTC, so they sort as text. Adding the label also updates the issue, in
# the same second, so an equal time has to pass. A new title in that second still refuses, because it
# has an event. A new body in that second has none in REST, so this can't see it
answer=$(jq -rn --rawfile template .github/ISSUE_TEMPLATE/change.md '
  def lines: gsub("\r"; "");
  input as $issue
  # Each page of events is an array of its own
  | [inputs[]] as $events
  | ([$events[] | select(.event == "labeled" and .label.name == "ready-for-dev") | .created_at] | max)
    as $labeled
  | ([$events[] | select(.event == "renamed") | .created_at] | max) as $renamed
  | ($issue.body // "" | lines) as $body
  | (reduce ($template | lines | scan("<!--(?:(?!-->)[\\s\\S])*-->")) as $comment
      ($body; split($comment) | join(""))) as $text
  # What is under a heading, without the empty bullets of the template
  | def section($name):
      [foreach ($text | split("\n")[]) as $line ({};
        if $line | test("^##? ") then { inside: ($line | test("^## +\($name) *$"; "i")) }
        else .text = $line end;
        if .inside and .text then .text else empty end)
      | select(test("^[-*\\s]*(\\[[ xX]?\\])?\\s*$") | not)];
  [ (if $issue.pull_request then "it is a pull request, not an issue" else empty end),
    (if $issue.state != "open" then "it is not open" else empty end),
    (if any($issue.labels[]; .name == "ready-for-dev") | not
      then "it has no ready-for-dev label"
      elif $labeled == null then "GitHub does not say when the label was added. Remove it and add it back"
      elif ($issue.updated_at | type) != "string" then "GitHub does not say when it last changed"
      elif $issue.updated_at > $labeled or ($renamed != null and $renamed >= $labeled)
      then "it changed after the label. GitHub does not say what changed: the text, a comment or a linked pull request. Read it again, then remove the label and add it back"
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
  | if . == [] then "ready" else map("  - " + .) | join("\n") end' <<<"$issue$events")

if [ "$answer" != ready ]; then
  printf 'Not ready: #%s\n%s\n' "$1" "$answer" >&2
  exit 1
fi
echo "Ready: #$1"
