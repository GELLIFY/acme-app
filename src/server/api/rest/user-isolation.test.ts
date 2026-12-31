import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { app } from "@/server/app";
import { db } from "@/server/db";
import { todoTable } from "@/server/db/schema/todos";
import { requestWithCookies } from "../../../tests/http";
import { signUp } from "../../../tests/sign-up";

/** Something a user owns, read and written directly in the database. */
type OwnedItem = {
  create: (userId: string) => Promise<{ id: string }>;
  find: (id: string) => Promise<unknown>;
};

const todo: OwnedItem = {
  create: async (userId) => {
    const [row] = await db
      .insert(todoTable)
      .values({ text: "private to its owner", userId })
      .returning();
    if (!row) throw new Error("Error creating a todo");
    return row;
  },
  find: async (id) => {
    const [row] = await db.select().from(todoTable).where(eq(todoTable.id, id));
    return row;
  },
};

/**
 * Every route with a parameter or a wildcard in its path, and the item it
 * identifies. Each entry becomes a test with two users. A new route with an id
 * fails the first test below until it is added here.
 *
 * `body` must be a valid change to the item, or the owner's request fails. Its
 * fields must be named as in the item, which is checked against it.
 */
const routesWithId: Record<string, { item: OwnedItem; body?: object }> = {
  "GET /api/rest/todos/:id": { item: todo },
  "PATCH /api/rest/todos/:id": { item: todo, body: { text: "changed" } },
  "DELETE /api/rest/todos/:id": { item: todo },
};

/** Paths with a wildcard that reach no user's item. Exact, so they hide nothing else. */
const routesWithoutId = [
  // Middleware
  "ALL /*",
  "ALL /api/rest/*",
  // The 404 for unknown paths
  "ALL /api/*",
  // Better Auth's own routes: the library checks who is asking
  "GET /api/auth/*",
  "POST /api/auth/*",
];

describe("a user cannot reach another user's data", () => {
  test("every route with an id is in routesWithId", () => {
    // A route is registered once for each of its middleware
    const registered = new Set(
      app.routes
        .filter(({ path }) => /[:*]/.test(path))
        .map(({ method, path }) => `${method} ${path}`),
    );
    const known = [...Object.keys(routesWithId), ...routesWithoutId];

    const untested = [...registered].filter((route) => !known.includes(route));
    expect(
      untested,
      `No two-user test for ${untested.join(", ")}. Add it to routesWithId, or to routesWithoutId if it reaches no user's item.`,
    ).toEqual([]);

    const removed = known.filter((route) => !registered.has(route));
    expect(
      removed,
      `${removed.join(", ")} is not in the app any more. Remove it from this file.`,
    ).toEqual([]);
  });

  test.each(Object.entries(routesWithId))(
    "%s works only for the owner",
    async (route, { item, body }) => {
      const owner = await signUp("owner@example.com");
      const other = await signUp("other@example.com");
      const { id } = await item.create(owner.userId);
      const before = await item.find(id);
      expect(before).toBeDefined();

      const [method = "", path = ""] = route.split(" ");
      const send = (cookies: Record<string, string>, itemId = id) =>
        app.request(
          requestWithCookies(path.replace(/:[^/]+|\*/, itemId), cookies, {
            method,
            ...(body && {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
          }),
        );

      expect((await send({})).status).toBe(401);

      // The same answer as for an id that does not exist
      const refused = await send(other.cookies);
      const unknown = await send(other.cookies, crypto.randomUUID());
      expect(refused.status).toBe(404);
      expect(unknown.status).toBe(404);
      expect(await refused.text()).toBe(await unknown.text());
      expect(await item.find(id)).toEqual(before);

      // The owner's request succeeds, so the 404 was about who asked
      expect((await send(owner.cookies)).ok).toBe(true);
      if (method !== "GET") expect(await item.find(id)).not.toEqual(before);
      if (body) expect(await item.find(id)).toMatchObject(body);
    },
  );

  test("GET /api/rest/todos lists only the user's own todos", async () => {
    const owner = await signUp("owner@example.com");
    const other = await signUp("other@example.com");
    const { id } = await todo.create(owner.userId);

    const list = async (cookies: Record<string, string>) => {
      const response = await app.request(
        requestWithCookies("/api/rest/todos", cookies),
      );
      return response.json();
    };

    expect(await list(other.cookies)).toEqual([]);
    expect(await list(owner.cookies)).toMatchObject([{ id }]);
  });
});
