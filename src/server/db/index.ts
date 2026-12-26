import { instrumentDrizzleClient } from "@kubiks/otel-drizzle";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { env } from "@/env";
import { createDsqlPool, retryRejectedQueries } from "./dsql";
import { schema } from "./schema";

const pool = env.DSQL_ENDPOINT
  ? createDsqlPool(env.DSQL_ENDPOINT)
  : new Pool({ connectionString: env.DATABASE_URL });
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
