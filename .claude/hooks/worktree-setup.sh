#!/usr/bin/env sh
# Prepare a session: install deps in a fresh worktree, then point the db commands
# at this branch's own database. Until .env.local says so they use the shared
# `main` database from .env. Postgres doesn't need to be running.
if [ "${CLAUDE_CODE_REMOTE:-}" = "true" ]; then
  # The cloud machine defaults to Node 22, this repo needs 24
  if [ -d /opt/node24/bin ]; then
    export PATH="/opt/node24/bin:$PATH"
    [ -n "${CLAUDE_ENV_FILE:-}" ] &&
      echo 'export PATH="/opt/node24/bin:$PATH"' >>"$CLAUDE_ENV_FILE"
  fi
  # Docker is installed there but not running
  if command -v dockerd >/dev/null && ! docker info >/dev/null 2>&1; then
    nohup dockerd >/tmp/dockerd.log 2>&1 </dev/null &
  fi
fi
if [ ! -d node_modules ]; then
  echo "[worktree-setup] node_modules missing → pnpm install" >&2
  pnpm install || exit 1
fi
bun scripts/provision-db.ts --env-only >&2
