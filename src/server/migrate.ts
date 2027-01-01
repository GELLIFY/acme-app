import { parseArgs } from "node:util";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

import { createPool } from "./db/pool";

// Applies the migrations, from the container image:
//
//   node dist/server/migrate.js [folder] [--timeout=<seconds>]
//
// It reads the environment itself, because src/env.ts asks for all the variables of the app, and
// a migration job has only these two.
const { DATABASE_URL, DB_AUTH } = process.env;

// The advisory lock that a run holds, so that two never apply the same migration. Any number does,
// as long as it stays the same: a run with another one wouldn't wait
const migrationLock = 7_236_237;

/** The message of an error and of what caused it. Drizzle's own says only which query failed. */
function explain(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // Node gives no message when it tried several addresses of a host, only a code
  const message = error.message || (error as NodeJS.ErrnoException).code;
  return error.cause ? `${message}: ${explain(error.cause)}` : `${message}`;
}

async function run() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { timeout: { type: "string", default: "300" } },
  });
  const seconds = Number(values.timeout);
  if (!(seconds > 0 && seconds <= 86_400)) {
    throw new Error("--timeout needs a number of seconds, at most 86400");
  }
  if (!DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const auth = DB_AUTH === "aws-iam" ? DB_AUTH : undefined;
  if (DB_AUTH && !auth) {
    throw new Error(`DB_AUTH is "${DB_AUTH}", but it can only be "aws-iam"`);
  }

  let waiting = false;
  // Ends the process itself: closing the pool would wait for the query that has no answer
  const deadline = setTimeout(() => {
    const reason = waiting ? ", because another run holds the lock" : "";
    console.error(
      `Migrations failed: not finished after ${seconds} seconds${reason}`,
    );
    process.exit(1);
  }, seconds * 1000);
  try {
    const pool = createPool(DATABASE_URL, auth, {
      // Enough for a database that has to wake up first
      connectionTimeoutMillis: 30_000,
      onLostConnection: ({ message }) =>
        console.error(`Lost the connection: ${message}`),
    });
    try {
      // One connection for the lock and the migrations. With two, a run could lose the lock and
      // go on migrating
      const client = await pool.connect();
      // Without a listener it would stop the process. The query that runs fails with this error
      client.on("error", () => {});
      try {
        const { rows } = await client.query(
          `select pg_try_advisory_lock(${migrationLock}) as locked`,
        );
        if (!rows[0].locked) {
          waiting = true;
          console.log("Another run holds the lock. Waiting for it to finish");
          await client.query(`select pg_advisory_lock(${migrationLock})`);
          waiting = false;
        }
        await migrate(drizzle(client), {
          migrationsFolder: positionals[0] ?? "migrations",
        });
      } finally {
        // Closes the connection, and with it Postgres releases the lock
        client.release(true);
      }
    } finally {
      await pool.end();
    }
  } finally {
    clearTimeout(deadline);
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
