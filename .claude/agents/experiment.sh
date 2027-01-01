#!/usr/bin/env bash
# Runs a command of an experiment away from real databases, keys and accounts.
#
#   experiment.sh <command>        with no database: an address that refuses every connection
#   experiment.sh --db <command>   with a Postgres of this worktree's own, started when it is missing
#   experiment.sh --stop           removes that Postgres
#
# The command doesn't get the variables of your shell, because there the shell wins over the files:
# a DATABASE_URL or a DSQL_ENDPOINT would decide where it writes. The worktree's .env and .env.local
# can hold real ones too, so it moves them aside, never deletes them, and writes its own. To give the
# command a variable, put `env NAME=value` in front of it.
# Its test is scripts/checks/experiment.test.ts
set -euo pipefail

stop() {
  echo "Stopped: $1" >&2
  exit 1
}
[ $# -gt 0 ] || stop "say which command to run, see the top of experiment.sh"

# The caller's variables could make git and cd answer about another folder
# shellcheck disable=SC2046 # One name per word
unset CDPATH $(git rev-parse --local-env-vars)
cd "$(dirname "$0")/../.."
here=$(pwd -P)
main=$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)
case "$here" in
  "$main"/.claude/worktrees/*) ;;
  *) stop "this is not a worktree made for an agent, under .claude/worktrees/" ;;
esac

container="experiment-$(basename "$here" | tr -c 'a-zA-Z0-9\n' '-')"
database=
case "$1" in
  --db | --stop)
    database=yes
    # Used for every call below, so that none reaches the Docker of another machine
    socket=$(docker context inspect --format '{{.Endpoints.docker.Host}}') || stop "Docker doesn't answer"
    [[ "$socket" == unix://* ]] || stop "Docker is on $socket, not on this machine"
    # Empty when there is no such container
    owner=$(docker -H "$socket" ps -a --filter "name=^$container\$" --format 'of {{.Label "experiment"}}') ||
      stop "Docker doesn't answer"
    [[ -z "$owner" || "$owner" == "of $here" ]] || stop "the container $container is not of this worktree"
    ;;
esac
if [ "$1" = --stop ]; then
  [ -z "$owner" ] || docker -H "$socket" rm -f -v "$container" >/dev/null
  exit
fi
if [ "$1" = --db ]; then shift; fi
[ $# -gt 0 ] || stop "say which command to run with the database"

keep() {
  local to=.env.kept.local number=1
  while [ -e "$to" ] || [ -L "$to" ]; do
    number=$((number + 1))
    to=.env.kept-$number.local
  done
  mv "$1" "$to"
  echo "Moved $1 to $to" >&2
}
[ -f .env.example ] || stop "there is no .env.example to start from"
nowhere=postgres://none:none@127.0.0.1:1
# It never names a database that exists, so a command that reads it by itself reaches none
env_file=$(grep -v DATABASE_URL= .env.example && echo "DATABASE_URL=$nowhere/none")
# A link is moved too, or the next line would write in the file it points to
if [ -L .env ] || { [ -e .env ] && [ "$(cat .env)" != "$env_file" ]; }; then keep .env; fi
printf '%s\n' "$env_file" >.env
# `pnpm dev` adds its two addresses to this one. With anything else in it, it isn't ours
if [ -L .env.local ] || { [ -e .env.local ] &&
  { ! grep -qx EXPERIMENT=1 .env.local || grep -qvE '^(EXPERIMENT|DATABASE_URL|BETTER_AUTH_URL)=' .env.local; }; }; then
  keep .env.local
fi
echo EXPERIMENT=1 >.env.local

# No credentials of AWS either: the SDK also looks in the home folder and asks the machine
clean=(env -i HOME="$HOME" PATH="$PATH" USER="${USER:-}" TMPDIR="${TMPDIR:-/tmp}"
  TERM="${TERM:-dumb}" LANG="${LANG:-C}" DSQL_ENDPOINT= DB_AUTH= AWS_CONFIG_FILE=/dev/null
  AWS_SHARED_CREDENTIALS_FILE=/dev/null AWS_EC2_METADATA_DISABLED=true)

if [ -z "$database" ]; then
  exec "${clean[@]}" POSTGRES_BASE_URL="$nowhere" DATABASE_URL="$nowhere/none" "$@"
fi

[ -d node_modules ] || stop "the packages are missing, run experiment.sh pnpm install first"
if [ -z "$owner" ]; then
  # Docker picks a free port
  docker -H "$socket" run --rm -d --name "$container" --label "experiment=$here" \
    -e POSTGRES_PASSWORD=postgres -p 127.0.0.1::5432 postgres:17 >/dev/null ||
    stop "$container didn't start. If another command is starting it, wait for that one and try again"
fi
address=$(docker -H "$socket" port "$container" 5432/tcp)
[[ "$address" =~ ^127\.0\.0\.1:[0-9]+$ ]] || stop "$container answers on \"$address\", not only on this machine"
tries=0
# Over TCP: while Postgres sets itself up, it answers only on its socket
until docker -H "$socket" exec "$container" pg_isready -q -h 127.0.0.1 -U postgres; do
  tries=$((tries + 1))
  [ "$tries" -lt 60 ] || stop "$container doesn't answer"
  sleep 0.5
done

clean+=(POSTGRES_BASE_URL="postgres://postgres:postgres@$address")
# Writes the address in .env.local, which wins over .env
"${clean[@]}" bun scripts/provision-db.ts --env-only
# Read the way the app and the db commands do, so this is where they will go
# shellcheck disable=SC2016 # The dollars belong to JavaScript
target=$("${clean[@]}" bun -e '
  await import("./src/load-env.ts");
  const url = URL.parse(process.env.DATABASE_URL);
  console.log(`${url?.host}${url?.pathname}`);')
[[ "$target" == "$address"/* ]] || stop "the commands would use $target, not $container on $address"
echo "Database: $target, in the container $container" >&2

exec "${clean[@]}" DATABASE_URL="postgres://postgres:postgres@$target" "$@"
