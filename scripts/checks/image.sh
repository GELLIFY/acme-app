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

# Without the other variables of the app, because the migrations must not need them
migrate() {
  compose run --rm --no-deps -T -e BETTER_AUTH_SECRET= -e RESEND_API_KEY= "$@" \
    app node dist/server/migrate.js
}
sql() { compose exec -T db psql -U postgres -d main -Atc "$1"; }
tables() {
  sql "select count(*) from information_schema.tables where table_schema = 'public'"
}
applied() { sql "select count(*) from drizzle.__drizzle_migrations"; }

echo "== Build"
compose build app
# Once more if the registry fails, which says nothing about the image
compose pull --quiet db || compose pull --quiet db
compose up -d --wait db

echo "== Migrations on an empty database"
[ "$(tables)" = 0 ] || fail "the database is not empty"
migrate
first="$(tables) tables, $(applied) migrations"
echo "$first"
[ "$(tables)" -gt 0 ] || fail "the migrations created no tables"

echo "== Migrations again"
migrate
second="$(tables) tables, $(applied) migrations"
echo "$second"
[ "$first" = "$second" ] || fail "the second run changed the database"

echo "== Migrations without a database"
# Nothing listens on port 1
if output=$(migrate -e DATABASE_URL=postgres://postgres:postgres@db:1/main 2>&1); then
  fail "the migrations passed without a database"
fi
echo "$output"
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
