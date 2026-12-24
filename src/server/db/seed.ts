import "@/load-env";

import { reset } from "drizzle-seed";
import { env } from "@/env";
import { auth } from "@/libs/better-auth/auth";
import { db } from ".";
import { assertLocalDatabase } from "./assert-local-database";
import { schema } from "./schema";
import { account, user } from "./schema/auth-schema";
import { todoTable } from "./schema/todos";

async function main() {
  assertLocalDatabase(env.DATABASE_URL);
  await reset(db, schema);

  // create a default user for seeding
  const [createdUser] = await db
    .insert(user)
    .values({
      email: "dev@example.com",
      name: "Dev User",
    })
    .returning({ id: user.id });

  // if something went wrong force exit
  if (!createdUser) throw new Error("Error creating user");

  // this will create a credential account with a default password
  const context = await auth.$context;
  const hash = await context.password.hash("password");
  await db.insert(account).values({
    userId: createdUser.id,
    providerId: "credential",
    accountId: createdUser.id,
    password: hash,
  });

  // Plain insert, so the database generates the ids: drizzle-seed fills uuid columns
  // with values that aren't valid UUIDs, and the API validators reject them
  await db.insert(todoTable).values([
    { userId: createdUser.id, text: "Read the docs", completed: true },
    { userId: createdUser.id, text: "Run the app locally", completed: true },
    { userId: createdUser.id, text: "Complete a todo" },
    { userId: createdUser.id, text: "Delete a todo" },
    { userId: createdUser.id, text: "Build the first feature" },
  ]);

  await db.$client.end();
}

await main();
