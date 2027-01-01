#!/usr/bin/env bash
# Runs a command of an experiment away from real databases, keys and accounts.
#
#   experiment.sh <command>        with no database: an address that refuses every connection
#   experiment.sh --db <command>   with a Postgres of this worktree's own, started when it is missing
#   experiment.sh --stop           removes that Postgres
#
# The command doesn't get the variables of your shell, because there the shell wins over the files:
# a DATABASE_URL or a DSQL_ENDPOINT would decide where it writes. For the same reason the worktree's
# .env, a copy of the real one, is replaced with .env.example. To give the command a variable, put
# `env NAME=value` in front of it. Its test is scripts/checks/experiment.test.ts
set -euo pipefail

stop() {
  echo "Stopped: $1" >&2
  exit 1
}
[ $# -gt 0 ] || stop "say which command to run, see the top of experiment.sh"
cd "$(dirname "$0")/../.."

# Before anything else: in someone's own checkout this would replace their .env
case "$(git rev-parse --absolute-git-dir)" in
  */worktrees/*) ;;
  *) stop "this is someone's own checkout, not a worktree" ;;
esac

container="experiment-$(basename "$PWD" | tr -c 'a-zA-Z0-9\n' '-')"
database=
case "$1" in
  --stop)
    docker rm -f "$container" >/dev/null
    exit
    ;;
  --db)
    database=yes
    shift
    [ $# -gt 0 ] || stop "say which command to run with the database"
    ;;
esac

# Removed first, because it could be a link to the real one
rm -f .env
cp .env.example .env

# No credentials of AWS either: the SDK also looks in the home folder and asks the machine
clean=(env -i HOME="$HOME" PATH="$PATH" USER="${USER:-}" TMPDIR="${TMPDIR:-/tmp}"
  TERM="${TERM:-dumb}" LANG="${LANG:-C}" AWS_CONFIG_FILE=/dev/null
  AWS_SHARED_CREDENTIALS_FILE=/dev/null AWS_EC2_METADATA_DISABLED=true)

if [ -z "$database" ]; then
  nowhere=postgres://none:none@127.0.0.1:1
  exec "${clean[@]}" POSTGRES_BASE_URL="$nowhere" DATABASE_URL="$nowhere/none" "$@"
fi

[ -d node_modules ] || stop "the packages are missing, run experiment.sh pnpm install first"
if [ -z "$(docker ps -q --filter "name=^$container\$")" ]; then
  # Docker picks a free port
  docker run --rm -d --name "$container" -e POSTGRES_PASSWORD=postgres -p 127.0.0.1::5432 \
    postgres:17 >/dev/null
fi
address=$(docker port "$container" 5432/tcp)
[[ "$address" =~ ^127\.0\.0\.1:[0-9]+$ ]] || stop "$container answers on \"$address\", not only on this machine"
tries=0
# Over TCP: while Postgres sets itself up, it answers only on its socket
until docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres; do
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
  const { DATABASE_URL = "", DSQL_ENDPOINT, DB_AUTH } = process.env;
  const url = URL.parse(DATABASE_URL);
  console.log(DSQL_ENDPOINT || DB_AUTH ? "a cloud database" : `${url?.host}${url?.pathname}`);')
[[ "$target" == "$address"/* ]] || stop "the commands would use $target, not $container on $address"
echo "Database: $target, in the container $container" >&2

exec "${clean[@]}" "$@"
