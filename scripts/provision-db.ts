import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";

import { assertLocalDatabase } from "@/server/db/assert-local-database";
import {
  adminDatabaseUrl,
  currentBranch,
  databaseName,
  databaseUrl,
  upsertEnvLocal,
} from "./lib/worktree";

/** Copy a usable .env (static secrets) into a fresh worktree if it lacks one. */
function bootstrapEnvFile(): void {
  if (existsSync(".env")) return;
  const worktrees = execFileSync("git", ["worktree", "list", "--porcelain"], {
    encoding: "utf8",
  });
  const primary = worktrees.match(/^worktree (.+)$/m)?.[1];
  const source =
    primary && existsSync(join(primary, ".env"))
      ? join(primary, ".env")
      : ".env.example";
  copyFileSync(source, ".env");
  console.log(`[provision] seeded .env from ${source}`);
}

/** Create the worktree's database if it does not yet exist. Returns true if created. */
async function ensureDatabase(name: string): Promise<boolean> {
  const pool = new Pool({ connectionString: adminDatabaseUrl() });
  try {
    const { rowCount } = await pool.query(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      [name],
    );
    if (rowCount) return false;
    // Identifier is derived from the branch and validated by databaseName(); not user input.
    await pool.query(`CREATE DATABASE "${name}"`);
    return true;
  } finally {
    await pool.end();
  }
}

/** Drop this branch's database, so it is rebuilt from the migrations and seed. */
async function dropDatabase(name: string): Promise<void> {
  assertLocalDatabase(adminDatabaseUrl());
  const pool = new Pool({ connectionString: adminDatabaseUrl() });
  try {
    // FORCE disconnects a dev server that is still using it
    await pool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  } finally {
    await pool.end();
  }
}

// Not through pnpm: in cloud sessions its launcher has no `#!` line and bun can't start it
function run([command = "", ...args]: string[], dbUrl: string): boolean {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: dbUrl },
  });
  if (result.error) {
    console.error(
      `[provision] could not run ${command}: ${result.error.message}`,
    );
  }
  return result.status === 0;
}

async function main(): Promise<void> {
  const flags = process.argv.slice(2);
  const branch = currentBranch();
  const name = databaseName(branch);
  const url = databaseUrl(branch);

  bootstrapEnvFile();
  upsertEnvLocal({ DATABASE_URL: url });
  // Session start: only point the db commands at this branch, Postgres may be off
  if (flags.includes("--env-only")) return;

  const push = flags.includes("--push");
  // Push can drop columns and tables
  if (push) assertLocalDatabase(url);
  if (flags.includes("--reset")) await dropDatabase(name);

  const created = await ensureDatabase(name);
  console.log(
    `[provision] branch=${branch} database=${name} ${created ? "(created)" : "(exists)"}`,
  );

  const steps: string[][] = [];
  if (created) steps.push(["drizzle-kit", "migrate"]);
  if (push) {
    const pushFlags = flags.filter((flag) => flag !== "--push");
    steps.push(["drizzle-kit", "push", ...pushFlags]);
  }
  // Last, because the seed needs the tables to match the schema
  if (created) steps.push(["bun", "src/server/db/seed.ts"]);

  for (const step of steps) {
    if (run(step, url)) continue;
    if (created) {
      // Or the next run would find it and skip the missing steps
      await dropDatabase(name);
      console.error(
        "[provision] setup failed, so the new database was removed. If a column or " +
          "table is missing, the schema is ahead of the migrations: run `pnpm db:generate` or `pnpm db:push` first.",
      );
    }
    process.exit(1);
  }
}

await main();
