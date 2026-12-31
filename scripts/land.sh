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

for tool in gh jq; do
  command -v "$tool" >/dev/null || refuse "missing tool: $tool"
done

# gh fills in {owner} and {repo} from the folder it runs in
pr=$(gh api graphql -F owner='{owner}' -F repo='{repo}' -F number="$number" -f query='
  query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        id state isDraft mergeable headRefOid baseRefName isInMergeQueue isMergeQueueEnabled
      }
    }
  }') || refuse "can't read pull request #$number"
field() { jq -r ".data.repository.pullRequest.$1" <<<"$pr"; }
head=$(field headRefOid)
base=$(field baseRefName)

[ "$(field state)" = OPEN ] || refuse "#$number is not open"
[ -z "$reviewed" ] || [ "$reviewed" = "$head" ] ||
  refuse "#$number is now at $head, not at the reviewed commit $reviewed. Review the new commits"
[ "$(field isMergeQueueEnabled)" = true ] ||
  refuse "the merge queue is off for $base. An admin turns it on, see docs/new-project.md"
if [ "$(field isInMergeQueue)" = true ]; then
  echo "#$number is already in the merge queue"
  exit
fi
[ "$(field isDraft)" = false ] || refuse "#$number is a draft"
case "$(field mergeable)" in
  MERGEABLE) ;;
  CONFLICTING) refuse "#$number has conflicts with $base" ;;
  *) refuse "GitHub doesn't know yet if #$number can be merged. Try again in a moment" ;;
esac

# From the rules of the branch, because a check that never started is in no list of results
required=$(gh api "repos/{owner}/{repo}/rules/branches/$(jq -rn --arg base "$base" '$base | @uri')?per_page=100") ||
  refuse "can't read the rules of $base"
required=$(jq '[.[] | select(.type == "required_status_checks")
  | .parameters.required_status_checks[].context] | unique' <<<"$required")
[ "$required" != "[]" ] || refuse "no ruleset of $base requires any check, so nothing would test #$number"

# gh fails here when no check has started: then every one of them is missing
results=$(gh pr checks "$number" --json name,bucket) || results="[]"
problems=$(jq -r --argjson required "$required" '. as $results | $required[] as $name
  | [$results[] | select(.name == $name).bucket] as $buckets
  | if $buckets == [] then "  \($name): did not start"
    elif $buckets - ["pass", "skipping"] == [] then empty
    else "  \($name): \($buckets - ["pass", "skipping"] | unique | join(", "))" end' <<<"$results")
[ -z "$problems" ] || refuse "#$number needs these checks to pass first:
$problems"

# GitHub refuses if someone pushed since the answers above
entry=$(gh api graphql -f id="$(field id)" -f head="$head" -f query='
  mutation($id: ID!, $head: GitObjectID!) {
    enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) {
      mergeQueueEntry { position }
    }
  }') || refuse "GitHub didn't accept #$number in the merge queue"
echo "#$number is in the merge queue at $head, position $(jq -r '.data.enqueuePullRequest.mergeQueueEntry.position' <<<"$entry")"
