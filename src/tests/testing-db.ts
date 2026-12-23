import { afterAll, afterEach, beforeEach, mock } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { reset } from "drizzle-seed";
import { user } from "@/server/db/schema/auth-schema";
import { schema } from "../server/db/schema";

const client = new PGlite();
const db = drizzle({
  client,
  schema,
  logger: false,
  casing: "snake_case",
});

// Only Next.js can resolve this import, and tests run outside it
await mock.module("server-only", () => ({}));

// Replace the database with a new in-memory database
await mock.module("../server/db", () => ({ client, db }));

// Apply migrations before each test
beforeEach(async () => {
  await migrate(db, { migrationsFolder: "src/server/db/migrations" });

  // create a test user
  await db.insert(user).values({
    id: "00000000-0000-0000-0000-000000000000",
    email: "dev@example.com",
    name: "Dev User",
  });
});

// Clean up the database after each test
afterEach(async () => {
  await reset(db, schema);
});

// Free up resources after all tests are done
afterAll(async () => {
  await client.close();
});
