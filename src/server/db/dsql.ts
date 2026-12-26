import {
  AuroraDSQLPool,
  isOCCError,
} from "@aws/aurora-dsql-node-postgres-connector";
import type { Pool } from "pg";

const maxAttempts = 5;

/**
 * Connections to Aurora DSQL. It has no passwords: each new connection signs in with a short
 * token made from the AWS credentials of the process.
 */
export function createDsqlPool(host: string) {
  const pool = new AuroraDSQLPool({ host, user: "admin", max: 2 });

  // Lambda freezes between requests, and a connection that closed meanwhile reports it here.
  // Without a listener that would stop the process; the pool replaces the connection by itself.
  pool.on("error", () => {});

  return pool;
}

/**
 * When two requests change the same row at once, DSQL rejects one instead of making it wait.
 * After this call, the pool runs a rejected query again. That is safe only for a query on its
 * own, because nothing of it was saved. A transaction has to start over from its first query,
 * so it doesn't get this.
 */
export function retryRejectedQueries(pool: Pool) {
  const query = pool.query.bind(pool) as (...args: unknown[]) => unknown;

  const withRetry = async (...args: unknown[]) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await query(...args);
      } catch (error) {
        if (attempt === maxAttempts || !isOCCError(error)) throw error;
        const wait = 10 * 2 ** attempt * (0.5 + Math.random() / 2);
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  };
  pool.query = withRetry as typeof pool.query;
}
