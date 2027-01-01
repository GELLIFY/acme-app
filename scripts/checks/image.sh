#!/usr/bin/env bash
# Builds the container image and uses it with an empty Postgres. CI runs this same command.
# It needs only Docker, opens no port on this machine and removes its containers when it ends.
set -euo pipefail
cd "$(dirname "$0")/../.."

# A project of its own for each run. Without --env-file, Compose would read your .env
compose() {
  docker compose --env-file /dev/null --project-name "image-check-$$" \
    -f docker-compose.yml -f scripts/checks/image.compose.yml "$@"
}
fail() {
  echo "FAILED: $1" >&2
  exit 1
}
trap 'compose down --volumes --rmi local --timeout 5 >/dev/null 2>&1' EXIT

# Without the other variables of the app, because the migrations must not need them. `timeout` is the
# one in the image, because macOS has none. It ends a run that hangs with exit code 143, but only
# inside a shell: as the first process of the container it says 0
migrate() {
  compose run --rm --no-deps -T -e BETTER_AUTH_SECRET= -e RESEND_API_KEY= "$@" \
    app sh -c 'timeout 60 node dist/server/migrate.js; exit $?'
}
sql() { compose exec -T db psql -U postgres -d main -Atc "$1"; }
tables() {
  sql "select count(*) from information_schema.tables where table_schema = 'public'"
}
# The whole schema and the migrations it says it has. Each dump has a random key in two lines. With
# `&&`, because two dumps that fail would look the same
state() {
  compose exec -T db pg_dump -U postgres -d main --schema-only |
    sed -E '/^\\(un)?restrict /d' &&
    sql "select * from drizzle.__drizzle_migrations order by id"
}

echo "== Build"
# Both once more, because a registry that fails says nothing about the image
compose build app || compose build app
compose pull --quiet db || compose pull --quiet db
compose up -d --wait db

echo "== Migrations on an empty database"
[ "$(tables)" = 0 ] || fail "the database is not empty"
migrate || fail "the migrations failed, or took more than a minute (exit code $?)"
first=$(state) || fail "can't read the state of the database"
echo "$(tables) tables"
[ "$(tables)" -gt 0 ] || fail "the migrations created no tables"

echo "== Migrations again"
migrate || fail "the second run failed, or took more than a minute (exit code $?)"
second=$(state) || fail "can't read the state of the database"
if [ "$first" != "$second" ]; then
  diff <(echo "$first") <(echo "$second") || true
  fail "the second run changed the database"
fi
echo "nothing changed in $(wc -l <<<"$first" | tr -d ' ') lines of schema and migrations"

echo "== Two runs at the same time"
# On an empty database of their own, with a data migration slow enough that the second run always
# finds the first one still at work. Everything happens in one container, so they start together
sql "create database twice" >/dev/null
code=0
output=$(compose run --rm --no-deps -T -e BETTER_AUTH_SECRET= -e RESEND_API_KEY= \
  -e DATABASE_URL=postgres://postgres:postgres@db:5432/twice app sh -s 2>&1 <<'EOF'
mkdir -p /tmp/migrations/meta
cat >/tmp/migrations/meta/_journal.json <<'JSON'
{"version":"7","dialect":"postgresql","entries":[
  {"idx":0,"version":"7","when":1,"tag":"0000_data","breakpoints":true}]}
JSON
cat >/tmp/migrations/0000_data.sql <<'SQL'
CREATE TABLE IF NOT EXISTS "item" ("name" text);
--> statement-breakpoint
SELECT pg_sleep(3);
--> statement-breakpoint
INSERT INTO "item" VALUES ('once');
SQL
timeout 60 node dist/server/migrate.js /tmp/migrations & first=$!
timeout 60 node dist/server/migrate.js /tmp/migrations & second=$!
failed=0
wait $first || failed=1
wait $second || failed=1
exit $failed
EOF
) || code=$?
echo "$output"
[ "$code" = 0 ] || fail "two runs at the same time should both succeed"
[[ "$output" == *"Another run holds the lock"* ]] || fail "no run waited for the other"
rows=$(compose exec -T db psql -U postgres -d twice -Atc 'select count(*) from item')
echo "$rows row"
[ "$rows" = 1 ] || fail "the data migration should run once"

echo "== Migrations without a database"
# Nothing listens on port 1
code=0
output=$(migrate -e DATABASE_URL=postgres://postgres:postgres@db:1/main 2>&1) || code=$?
echo "$output"
echo "exit code $code"
[ "$code" = 1 ] || fail "the migrations should end by themselves with exit code 1"
[[ "$output" == *"Migrations failed"*ECONNREFUSED* ]] || fail "the message doesn't say why"

echo "== Start"
# Waits for the health check of the container, which asks /api/health
compose up -d --wait --no-deps app || { compose logs app; fail "the app is not healthy"; }
compose exec -T app node -e \
  'fetch("http://localhost:8080/api/health").then(async (r) => console.log(r.status, await r.text()))'

echo "== Stop"
container=$(compose ps -q app)
# Sends SIGTERM, and kills the app if it is still there after the timeout
compose stop --timeout 10 app
code=$(docker inspect --format '{{.State.ExitCode}}' "$container")
echo "exit code $code"
[ "$code" = 0 ] || fail "the app didn't stop by itself on SIGTERM"

echo "ok      image"
