import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

import { createPool } from "./db/pool";

// Applies the migrations, from the container image: `node dist/server/migrate.js`. The folder can
// be given as an argument. It reads the environment itself, because src/env.ts asks for all the
// variables of the app, and a migration job has only these two.
const { DATABASE_URL, DB_AUTH } = process.env;
const migrationsFolder = process.argv[2] ?? "migrations";

/** The message of an error and of what caused it. Drizzle's own says only which query failed. */
function explain(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // Node gives no message when it tried several addresses of a host, only a code
  const message = error.message || (error as NodeJS.ErrnoException).code;
  return error.cause ? `${message}: ${explain(error.cause)}` : `${message}`;
}

async function run() {
  if (!DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const auth = DB_AUTH === "aws-iam" ? DB_AUTH : undefined;
  if (DB_AUTH && !auth) {
    throw new Error(`DB_AUTH is "${DB_AUTH}", but it can only be "aws-iam"`);
  }

  const pool = createPool(DATABASE_URL, auth, {
    // Enough for a database that has to wake up first
    connectionTimeoutMillis: 30_000,
  });
  try {
    await migrate(drizzle(pool), { migrationsFolder });
  } finally {
    await pool.end();
  }
}

try {
  await run();
  console.log("The database has all the migrations");
} catch (error) {
  // Not the error itself: it can contain the address with its password
  console.error(`Migrations failed: ${explain(error)}`);
  process.exitCode = 1;
}
