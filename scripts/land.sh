#!/usr/bin/env bash
# Puts a pull request in the merge queue. It is the only way a change reaches main.
#
#   pnpm land 123                  the pull request as it is now
#   pnpm land 123 --head <sha>     only if this full commit is still its last one
#
# It can't merge around the queue: it always asks GitHub for `merge_action: merge_queue`. The default
# action, like `gh pr merge`, would merge directly when the queue is off. So don't change it, and
# don't pass arguments through.
# It uses only GitHub's REST API, because Claude Code's cloud sessions refuse GraphQL.
set -euo pipefail
# For what nobody foresaw, such as an empty answer: `set -e` stops the script, and this says so
trap 'echo "Stopped: GitHub gave an unexpected answer. Look at the pull request before you try again" >&2' ERR

refuse() {
  echo "Not landed: $1" >&2
  exit 1
}

usage="Usage: pnpm land <pull request number> [--head <full commit sha>]"
[ $# -eq 1 ] || { [ $# -eq 3 ] && [ "$2" = "--head" ]; } || refuse "$usage"
[[ "$1" =~ ^[1-9][0-9]*$ ]] || refuse "$usage"
[ $# -eq 1 ] || [[ "$3" =~ ^[0-9a-f]{40}$ ]] || refuse "$usage"
number=$1
reviewed=${3:-}

# pnpm puts node_modules/.bin first in PATH, so a package could bring its own gh, jq or git. Leave
# out every folder of the repo and of node_modules. Only builtins up to here
cd "${0%/*}/.."
root=$(pwd -P)
IFS=: read -ra folders <<<"$PATH"
safe=
for folder in "${folders[@]}"; do
  [[ "$folder" == /* ]] || continue
  folder=$(cd "$folder" 2>/dev/null && pwd -P) || continue
  [[ "$folder/" == "$root"/* || "$folder/" == */node_modules/* ]] || safe+="${safe:+:}$folder"
done
PATH=${safe:-/usr/bin:/bin}
for tool in gh jq; do
  command -v "$tool" >/dev/null || refuse "missing tool: $tool"
done

# gh fills in {owner} and {repo} from the folder it runs in
repo="repos/{owner}/{repo}"
pr=$(gh api "$repo/pulls/$number") || refuse "can't read pull request #$number"
# `input` fails on an empty answer. Every comparison below names the value that lets it through
field() { jq -rn "input | $1" <<<"$pr"; }
state=$(field 'if .merged then "MERGED" else .state | ascii_upcase end')
head=$(field .head.sha)
base=$(field .base.ref)
default=$(field .base.repo.default_branch)

[ "$state" = OPEN ] || refuse "#$number is $state, not open"
# A fork that was deleted has no repo
[ "$(field '.head.repo.id != null and .head.repo.id == .base.repo.id')" = true ] ||
  refuse "#$number comes from a fork. A person has to bring its commits into a branch of this repo"
[ "$base" = "$default" ] || refuse "#$number goes into $base, not into $default"
[ -z "$reviewed" ] || [ "$reviewed" = "$head" ] ||
  refuse "#$number is now at $head, not at the reviewed commit $reviewed. Review the new commits"
[ "$(field .draft)" = false ] || refuse "#$number is a draft"
case "$(field .mergeable)" in
  true) ;;
  false) refuse "#$number has conflicts with $base" ;;
  *) refuse "GitHub doesn't know yet if #$number can be merged. Try again in a moment" ;;
esac

# From the rules of the branch, because a check that never started is in no list of results
rules=$(gh api "$repo/rules/branches/$(jq -rn --arg base "$base" '$base | @uri')?per_page=100") ||
  refuse "can't read the rules of $base"
queue=$(jq -rn 'input | any(.[]; .type == "merge_queue")' <<<"$rules")
[ "$queue" = true ] ||
  refuse "the merge queue is off for $base. An admin turns it on, see docs/new-project.md"

# The workflow runs last: every check in the first answer then has its run in the third
checks=$(gh api "$repo/commits/$head/check-runs?per_page=100") ||
  refuse "can't read the checks of #$number"
statuses=$(gh api "$repo/commits/$head/status?per_page=100") ||
  refuse "can't read the commit statuses of #$number"
runs=$(gh api "$repo/actions/runs?head_sha=$head&per_page=100") ||
  refuse "can't read the workflow runs of #$number"

# Says "ready" only when every required check passed, so no answer can't look like a good one.
# A workflow can run twice on a commit, for example after a new label: like GitHub, look only at
# its last run. When the rule names an app, only a result from that app counts as the check.
# Workflows without an id would count as one, and a pass in one would hide a failure in another
verdict=$(jq -rn --arg head "$head" '
  input as $rules | input as $checks | input as $statuses | input as $runs
  | ([$rules[] | select(.type == "required_status_checks")
    | .parameters.required_status_checks[]] | unique) as $required
  | ($runs.workflow_runs | map({ key: "\(.check_suite_id)", value: { event, workflow_id } })
    | from_entries) as $workflows
  | ($checks.check_runs | map(. + { workflow: $workflows["\(.check_suite.id)"] })) as $jobs
  | [ ($jobs | group_by(.workflow)[]
      | (map(.check_suite.id) | max) as $last
      | .[] | select(.workflow == null or .check_suite.id == $last)
      | { name, app: .app.id,
          result: (if .status == "completed" then .conclusion else .status end) }),
    ($statuses.statuses[] | { name: .context, app: null, result: .state })
  ] as $results
  | [$required[] as $check
    | [$results[] | select(.name == $check.context)] as $found
    | (($found | map(.result)) - ["success", "skipped", "neutral"] | unique) as $bad
    | if $bad != [] then "  \($check.context): \($bad | map(tostring) | join(", "))"
      elif any($found[]; $check.integration_id == null or .app == $check.integration_id) then empty
      else "  \($check.context): did not start" end
  ] as $problems
  | if $required == [] then "no ruleset requires any check, so nothing would test it"
    elif any($checks.total_count, $statuses.total_count, $runs.total_count; . > 100)
    then "it has more than 100 checks, and this script reads 100"
    elif any($jobs[].head_sha, $statuses.sha; . != $head)
    then "GitHub gave the checks of another commit. Try again in a moment"
    elif any($jobs[]; .workflow != null and .workflow.workflow_id == null)
    then "some checks have no workflow id, so a failure could hide behind a later pass"
    elif $problems != [] then "these checks have to pass first:\n\($problems | join("\n"))"
    else "ready" end' <<<"$rules$checks$statuses$runs")
[ "$verdict" = ready ] || refuse "#$number is not ready: $verdict"

# GitHub refuses if someone pushed since the answers above. It answers before it is done, so ask
# until it says how it went. Only `enqueued` is a success
merge="$repo/pulls/$number/merge-async"
version="X-GitHub-Api-Version: 2026-03-10"
answer=$(gh api -X PUT "$merge" -H "$version" -f merge_action=merge_queue -f sha="$head") ||
  # An earlier request can still be running (409), or the answer got lost on the way
  refuse "GitHub didn't confirm that #$number is in the merge queue. Look at the pull request before you try again"
status=$(jq -ern 'input | .status' <<<"$answer")
if [ "$status" = pending ]; then
  uuid=$(jq -ern 'input | .details.uuid' <<<"$answer")
  for ((try = 0; try < 30; try++)); do
    sleep 2
    # One answer that gets lost doesn't say how it went
    answer=$(gh api "$merge/$uuid" -H "$version") || continue
    status=$(jq -ern 'input | .status' <<<"$answer")
    [ "$status" = pending ] || break
  done
fi
case "$status" in
  enqueued) echo "#$number is in the merge queue at $head" ;;
  failed) refuse "GitHub didn't accept #$number in the merge queue: $(jq -rn 'input | .details.message' <<<"$answer")" ;;
  pending) refuse "GitHub hasn't said yet if #$number is in the merge queue. Look at the pull request before you try again" ;;
  *) refuse "GitHub answered \"$status\" for #$number, not \"enqueued\". Look at the pull request before you try again" ;;
esac
