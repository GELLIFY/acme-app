#!/usr/bin/env bash
# Puts a pull request in the merge queue. It is the only way a change reaches main.
#
#   pnpm land 123                  the pull request as it is now
#   pnpm land 123 --head <sha>     only if this full commit is still its last one
#
# It can't merge around the queue: it calls enqueuePullRequest, which adds to the queue or fails.
# `gh pr merge` would merge directly when the queue is off, and with checks still running it would
# land whatever is pushed later. So don't use it here, and don't pass arguments through.
# shellcheck disable=SC2016 # The dollars in single quotes belong to GraphQL and jq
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

# The commit and its checks in one answer, so the checks can't belong to another commit.
# gh fills in {owner} and {repo} from the folder it runs in
pr=$(gh api graphql -F owner='{owner}' -F repo='{repo}' -F number="$number" -f query='
  query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      defaultBranchRef { name }
      pullRequest(number: $number) {
        id state isDraft isCrossRepository mergeable headRefOid baseRefName
        isInMergeQueue isMergeQueueEnabled
        commits(last: 1) {
          nodes {
            commit {
              oid
              statusCheckRollup {
                contexts(first: 100) {
                  pageInfo { hasNextPage }
                  nodes {
                    ... on CheckRun {
                      name status conclusion
                      checkSuite {
                        databaseId app { databaseId }
                        workflowRun { event workflow { databaseId } }
                      }
                    }
                    ... on StatusContext { context state }
                  }
                }
              }
            }
          }
        }
      }
    }
  }') || refuse "can't read pull request #$number and its checks"
# `input` fails on an empty answer. Every comparison below names the value that lets it through
field() { jq -rn "input | .data.repository$1" <<<"$pr"; }
state=$(field .pullRequest.state)
head=$(field .pullRequest.headRefOid)
base=$(field .pullRequest.baseRefName)
default=$(field .defaultBranchRef.name)

[ "$state" = OPEN ] || refuse "#$number is $state, not open"
[ "$(field .pullRequest.isCrossRepository)" = false ] ||
  refuse "#$number comes from a fork. A person has to bring its commits into a branch of this repo"
[ "$base" = "$default" ] || refuse "#$number goes into $base, not into $default"
[ -z "$reviewed" ] || [ "$reviewed" = "$head" ] ||
  refuse "#$number is now at $head, not at the reviewed commit $reviewed. Review the new commits"
[ "$(field .pullRequest.isMergeQueueEnabled)" = true ] ||
  refuse "the merge queue is off for $base. An admin turns it on, see docs/new-project.md"
if [ "$(field .pullRequest.isInMergeQueue)" = true ]; then
  echo "#$number is already in the merge queue"
  exit
fi
[ "$(field .pullRequest.isDraft)" = false ] || refuse "#$number is a draft"
case "$(field .pullRequest.mergeable)" in
  MERGEABLE) ;;
  CONFLICTING) refuse "#$number has conflicts with $base" ;;
  *) refuse "GitHub doesn't know yet if #$number can be merged. Try again in a moment" ;;
esac
[ "$(field '.pullRequest.commits.nodes[0].commit.oid')" = "$head" ] ||
  refuse "GitHub is still reading the last push to #$number. Try again in a moment"

# From the rules of the branch, because a check that never started is in no list of results
rules=$(gh api "repos/{owner}/{repo}/rules/branches/$(jq -rn --arg base "$base" '$base | @uri')?per_page=100") ||
  refuse "can't read the rules of $base"

# Says "ready" only when every required check passed, so no answer can't look like a good one.
# A workflow can run twice on a commit, for example after a new label: like GitHub, look only at
# its last run. When the rule names an app, only a result from that app counts as the check.
# Workflows without an id would count as one, and a pass in one would hide a failure in another
verdict=$(jq -rn '
  input as $pr | input as $rules
  | ([$rules[] | select(.type == "required_status_checks")
    | .parameters.required_status_checks[]] | unique) as $required
  | $pr.data.repository.pullRequest.commits.nodes[0].commit.statusCheckRollup.contexts as $checks
  | [$checks.nodes // [] | group_by(.checkSuite.workflowRun)[]
    | (map(.checkSuite.databaseId) | max) as $last
    | .[] | select(.checkSuite.workflowRun == null or .checkSuite.databaseId == $last)
    | { name: (.name // .context), app: .checkSuite.app.databaseId,
        result: (if .status and .status != "COMPLETED" then .status else .conclusion // .state end) }
  ] as $results
  | [$required[] as $check
    | [$results[] | select(.name == $check.context)] as $found
    | (($found | map(.result)) - ["SUCCESS", "SKIPPED", "NEUTRAL"] | unique) as $bad
    | if $bad != []
      then "  \($check.context): \($bad | map(tostring | ascii_downcase) | join(", "))"
      elif any($found[]; $check.integration_id == null or .app == $check.integration_id) then empty
      else "  \($check.context): did not start" end
  ] as $problems
  | if $required == [] then "no ruleset requires any check, so nothing would test it"
    elif $checks.pageInfo.hasNextPage then "it has more than 100 checks, and this script reads 100"
    elif any($checks.nodes[]?; .checkSuite.workflowRun != null
      and .checkSuite.workflowRun.workflow.databaseId == null)
    then "some checks have no workflow id, so a failure could hide behind a later pass"
    elif $problems != [] then "these checks have to pass first:\n\($problems | join("\n"))"
    else "ready" end' <<<"$pr$rules")
[ "$verdict" = ready ] || refuse "#$number is not ready: $verdict"

# GitHub refuses if someone pushed since the answers above
entry=$(gh api graphql -f id="$(field .pullRequest.id)" -f head="$head" -f query='
  mutation($id: ID!, $head: GitObjectID!) {
    enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) {
      mergeQueueEntry { position }
    }
  }') || refuse "GitHub didn't accept #$number in the merge queue"
position=$(jq -ern 'input | .data.enqueuePullRequest.mergeQueueEntry.position' <<<"$entry")
echo "#$number is in the merge queue at $head, position $position"
