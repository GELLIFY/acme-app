import { Signer } from "@aws-sdk/rds-signer";
import { createPool } from "@/server/db/pool";
import { docker, imageUri, platform } from "./images";
import { region, sleep } from "./shared";

/** The app's own database user. infra/stage.yaml lets the function sign in only as this one. */
const appUser = "app";
const database = "main";

/** What the app gets. It has no password: the app signs in with the role of the function. */
export const databaseUrl = (host: string) =>
  `postgres://${appUser}@${host}:5432/${database}`;

/** The one that AWS creates, with a database of the same name. */
const adminUser = "postgres";

type Query = (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;

/** Signs in with the AWS identity of whoever runs the command, and wakes the database if it sleeps. */
async function withDatabase<T>(
  url: string,
  work: (query: Query) => Promise<T>,
) {
  const pool = createPool(url, "aws-iam", {
    connectionTimeoutMillis: 60_000,
    // The query that needed it fails by itself
    onLostConnection: () => {},
    createSigner: (config) => new Signer({ ...config, region }),
  });
  try {
    const giveUp = Date.now() + 120_000;
    for (;;) {
      try {
        await pool.query("select 1");
        break;
      } catch (error) {
        if (Date.now() > giveUp) throw error;
        await sleep(1000);
      }
    }
    return await work((sql) => pool.query(sql));
  } finally {
    await pool.end();
  }
}

/**
 * Creates the app's user and its database, if they aren't there yet. It owns the database, because
 * the migrations run as this user too. Returns whether it changed something.
 */
export const prepareDatabase = (host: string) =>
  withDatabase(
    `postgres://${adminUser}@${host}:5432/${adminUser}`,
    async (query) => {
      const exists = async (sql: string) => (await query(sql)).rows.length > 0;
      const user = await exists(
        `select from pg_roles where rolname = '${appUser}'`,
      );
      if (!user) {
        // One request, so Postgres does all of it or nothing
        await query(`
          create role ${appUser} login;
          grant rds_iam to ${appUser};
          grant ${appUser} to current_user;
        `);
      }
      // Apart, because Postgres creates a database only outside a transaction
      const ready = await exists(
        `select from pg_database where datname = '${database}'`,
      );
      if (!ready) await query(`create database ${database} owner ${appUser}`);
      return !user || !ready;
    },
  );

export const wakeDatabase = (host: string) =>
  withDatabase(databaseUrl(host), async () => {});

/**
 * Applies the migrations that the image contains, from this machine. The container gets a token for
 * this one database, valid for 15 minutes, and not the AWS credentials it was made from.
 */
export async function migrate(account: string, digest: string, host: string) {
  const token = await new Signer({
    hostname: host,
    port: 5432,
    username: appUser,
    region,
  }).getAuthToken();
  const url = new URL(databaseUrl(host));
  url.password = encodeURIComponent(token);
  url.searchParams.set("sslmode", "verify-full");
  try {
    docker(
      [
        "run",
        "--rm",
        // Passes on Ctrl+C, which Node ignores as the first process of a container
        "--init",
        "--pull=never",
        `--platform=${platform}`,
        // Only the name: the value would be in the list of processes
        "--env=DATABASE_URL",
        imageUri(account, digest),
        "node",
        "dist/server/migrate.js",
      ],
      { env: { DATABASE_URL: url.href } },
    );
  } catch (error) {
    // The container has already said why
    throw new Error("The migrations failed, so the image was not released", {
      cause: error,
    });
  }
}
