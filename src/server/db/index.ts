import { instrumentDrizzleClient } from "@kubiks/otel-drizzle";
import { drizzle } from "drizzle-orm/node-postgres";

import { env } from "@/env";
import { serverLogger } from "@/server/logger";
import { createDsqlPool, retryRejectedQueries } from "./dsql";
import { createPool } from "./pool";
import { schema } from "./schema";

const pool = env.DSQL_ENDPOINT
  ? createDsqlPool(env.DSQL_ENDPOINT)
  : createPool(env.DATABASE_URL, env.DB_AUTH, {
      onLostConnection: (error) =>
        serverLogger.warn("Lost an idle database connection", { error }),
    });
if (env.DB_RETRY === "1") retryRejectedQueries(pool);

const drizzleClient = drizzle(pool, {
  schema,
  casing: "snake_case",
});

// Add instrumentation
instrumentDrizzleClient(drizzleClient, {
  dbSystem: "postgresql",
  tracerName: "drizzle",
});

export const db = drizzleClient;

// Helper type for database client
export type DBType = typeof db;
export type TXType = Parameters<Parameters<DBType["transaction"]>[0]>[0];
export type DBClient = DBType | TXType;
