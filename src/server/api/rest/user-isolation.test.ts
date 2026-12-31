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
 * Every REST route with a parameter in its path, and the item the parameter
 * identifies. Each entry becomes a test with two users. A new route with an id
 * fails the first test below until it is added here.
 *
 * `body` must be a valid change to the item, or the owner's request fails.
 */
const routesWithId: Record<string, { item: OwnedItem; body?: object }> = {
  "GET /api/rest/todos/:id": { item: todo },
  "PATCH /api/rest/todos/:id": { item: todo, body: { text: "changed" } },
  "DELETE /api/rest/todos/:id": { item: todo },
};

describe("a user cannot reach another user's data", () => {
  test("every REST route with an id is in routesWithId", () => {
    const registered = app.routes
      .filter(({ path }) => path.startsWith("/api/rest/") && path.includes(":"))
      .map(({ method, path }) => `${method} ${path}`);

    // A route is registered once for each of its middleware
    expect([...new Set(registered)].sort()).toEqual(
      Object.keys(routesWithId).sort(),
    );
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
      const send = (cookies: Record<string, string>) =>
        app.request(
          requestWithCookies(path.replace(/:[^/]+/, id), cookies, {
            method,
            ...(body && {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
          }),
        );

      expect((await send({})).status).toBe(401);

      // The same answer as for an id that does not exist
      expect((await send(other.cookies)).status).toBe(404);
      expect(await item.find(id)).toEqual(before);

      // The owner's request succeeds, so the 404 was about who asked
      expect((await send(owner.cookies)).ok).toBe(true);
      if (method !== "GET") expect(await item.find(id)).not.toEqual(before);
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
