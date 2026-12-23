#!/usr/bin/env sh
# Prepare a session: install deps in a fresh worktree, then point the db commands
# at this branch's own database. Until .env.local says so they use the shared
# `main` database from .env. Postgres doesn't need to be running.
if [ ! -d node_modules ]; then
  echo "[worktree-setup] node_modules missing → pnpm install" >&2
  pnpm install || exit 1
fi
bun scripts/provision-db.ts --env-only >&2
