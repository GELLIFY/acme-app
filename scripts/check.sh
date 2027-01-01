#!/usr/bin/env bash
# The checks a change has to pass. CI runs these same commands on every PR.
#
#   scripts/check.sh              run everything
#   scripts/check.sh lint test    run only these (lint, migrations, typecheck, test, build)
#
# Works from a fresh clone: it needs Node, pnpm and bun, but no .env and no
# database, because the tests use an in-memory one.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

# Fake values, so a check never uses the real keys in your .env
export CI=true
export SKIP_ENV_VALIDATION=1
export DATABASE_URL="postgres://check:check@localhost:5432/check"
export BETTER_AUTH_SECRET="fake-secret-for-checks-only-0123456789"
export BETTER_AUTH_URL="http://localhost:3000"
export RESEND_API_KEY="re_fake_key_for_checks"
# Skipping env validation also skips the defaults in src/env.ts
export OTEL_TRACES_SAMPLER_ARG="0.05"
# Same time zone everywhere, so a test can't pass in CI and fail on a laptop
export TZ=UTC

[ $# -gt 0 ] || set -- lint migrations typecheck test build
for name in "$@"; do
  case "$name" in
    lint | migrations | typecheck | test | build) ;;
    *) echo "Unknown check: $name (use lint, migrations, typecheck, test or build)" >&2; exit 1 ;;
  esac
done

for tool in node pnpm bun; do
  command -v "$tool" >/dev/null || { echo "Missing tool: $tool" >&2; exit 1; }
done

logs=$(mktemp -d)
trap 'rm -rf "$logs"' EXIT

# Before the install and whatever the checks asked for, because CI runs them in separate jobs
if ! bun --no-env-file scripts/checks/pnpm-version.ts; then
  echo "FAILED: pnpm version"
  exit 1
fi
if ! bun scripts/checks/package-versions.ts; then
  echo "FAILED: package versions"
  exit 1
fi
if ! bun scripts/checks/land-command.ts; then
  echo "FAILED: land command"
  exit 1
fi

# No install scripts and no pnpmfile: they run before the checks and could change them
if ! pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile >"$logs/install" 2>&1; then
  cat "$logs/install"
  echo "FAILED: install"
  exit 1
fi

# Straight to the tools, not through package.json scripts: a change to the product may edit
# package.json, and must not decide what a check does. Not through node_modules/.bin either: any
# package can put a command with the same name there
oxlint=node_modules/oxlint/bin/oxlint
oxfmt=node_modules/oxfmt/bin/oxfmt
tsc=node_modules/typescript/bin/tsc
vite=node_modules/vite/bin/vite.js
# Oxlint looks for this one in .bin too, unless it is told where it is
export OXLINT_TSGOLINT_PATH="$PWD/node_modules/oxlint-tsgolint/bin/tsgolint.js"
check() {
  case "$1" in
    lint) node "$oxlint" && node "$oxfmt" --check ;;
    migrations) bun scripts/checks/migrations.ts ;;
    typecheck) node "$tsc" --noEmit --project tsconfig.json ;;
    test)
      # The exit code alone isn't enough: see test-summary.ts
      bun test 2>&1 | tee "$logs/test-output" &&
        bun scripts/checks/test-summary.ts "$logs/test-output"
      ;;
    build)
      node "$vite" build --config vite.config.ts &&
        node "$vite" build --config vite.config.ts --ssr
      ;;
  esac
}

run() {
  if check "$1" >"$logs/$1" 2>&1; then touch "$logs/$1.ok"; fi
}

for name in "$@"; do run "$name" & done
wait

failed=()
for name in "$@"; do
  [ -e "$logs/$name.ok" ] && continue
  failed+=("$name")
  echo "=== $name ==="
  cat "$logs/$name"
done

echo
for name in "$@"; do
  if [ -e "$logs/$name.ok" ]; then echo "ok      $name"; else echo "FAILED  $name"; fi
done
[ ${#failed[@]} -eq 0 ]
