import { spawnSync } from "node:child_process";
import {
  cpSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { extname, join } from "node:path";
import { getMigrationStatus, migrate } from "@aws/aurora-dsql-drizzle";
import { drizzle } from "drizzle-orm/node-postgres";
import { createDsqlPool } from "@/server/db/dsql";
import { schema } from "@/server/db/schema";
import { finishForDsql } from "./dsql-sql";

const migrationsFolder = "dist/dsql-migrations";

type Stage = "preview" | "production";

/** The app's migrations, rewritten for Aurora DSQL by AWS's own tool. */
function prepareMigrations(stage: Stage) {
  rmSync(migrationsFolder, { recursive: true, force: true });
  cpSync("src/server/db/migrations", migrationsFolder, { recursive: true });
  for (const name of readdirSync(migrationsFolder)) {
    if (extname(name) !== ".sql") continue;
    const file = join(migrationsFolder, name);
    const { status, stderr } = spawnSync(
      "node_modules/.bin/aurora-dsql-drizzle",
      ["transform", file, "-o", file],
      { encoding: "utf8" },
    );
    // 3 means converted, with notes to read
    if (status !== 0 && status !== 3) throw new Error(`${name}: ${stderr}`);
    const converted = readFileSync(file, "utf8");
    writeFileSync(
      file,
      finishForDsql(converted, { repeatable: stage === "preview" }),
    );
  }
}

export const connect = (host: string) =>
  drizzle(createDsqlPool(host), { schema, casing: "snake_case" });

export async function withDatabase<T>(
  host: string,
  work: (db: ReturnType<typeof connect>) => Promise<T>,
) {
  const db = connect(host);
  try {
    return await work(db);
  } finally {
    await db.$client.end();
  }
}

/** Runs the migrations this database doesn't have yet. */
export async function runMigrations(host: string, stage: Stage) {
  prepareMigrations(stage);
  await withDatabase(host, async (db) => {
    const result = await migrate(db as never, { migrationsFolder });
    if (!result.success) {
      const { migrationName, statementIndex, message } = result.error ?? {};
      throw new Error(
        `Migration ${migrationName} stopped at statement ${statementIndex}: ${message}`,
      );
    }
  });
}

export async function hasNewMigrations(host: string) {
  prepareMigrations("preview");
  return withDatabase(host, async (db) => {
    const status = await getMigrationStatus(db as never, { migrationsFolder });
    return status.pendingStatements > 0;
  });
}
