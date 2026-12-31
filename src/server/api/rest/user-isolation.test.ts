import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { app } from "@/server/app";
import { db } from "@/server/db";
import { todoTable } from "@/server/db/schema/todos";
import { pages } from "@/server/pages";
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

/**
 * Paths with a wildcard that reach no user's item, and how many handlers and
 * middleware each one has. The number makes a new one on the same path fail the
 * test. Change it only after checking that the new one reaches no user's item.
 */
const routesWithoutId: Record<string, number> = {
  // Middleware of the app and of the pages
  "ALL /*": 6,
  "ALL /api/rest/*": 6,
  // The 404 for unknown paths
  "ALL /api/*": 1,
  // Better Auth's own routes: the library checks who is asking
  "GET /api/auth/*": 1,
  "POST /api/auth/*": 1,
  // The files Vite built, the same for everyone
  "ALL /assets/*": 2,
  "GET /*": 1,
};

/**
 * What the files that start the server add around `app` and `pages`. Importing
 * them would start it, so the test reads their code instead: the first line of
 * each call, not what a middleware does inside.
 */
const entryFiles: Record<string, string[]> = {
  "index.ts": [
    ".use(async (c, next) => {",
    '.route("/", app)',
    '.route("/", pages)',
  ],
  "lambda.ts": [".use(async (c, next) => {", '.route("/", app)'],
  "handler.ts": [],
};

describe("a user cannot reach another user's data", () => {
  test("every route with an id is in routesWithId", () => {
    // A route is registered once for each of its middleware
    const registered: Record<string, number> = {};
    for (const { method, path } of [...app.routes, ...pages.routes]) {
      if (!/[:*]/.test(path)) continue;
      const route = `${method} ${path}`;
      registered[route] = (registered[route] ?? 0) + 1;
    }
    const known = [
      ...Object.keys(routesWithId),
      ...Object.keys(routesWithoutId),
    ];

    const untested = Object.keys(registered).filter(
      (route) => !known.includes(route),
    );
    expect(
      untested,
      `No two-user test for ${untested.join(", ")}. Add it to routesWithId, or to routesWithoutId if it reaches no user's item.`,
    ).toEqual([]);

    const removed = known.filter((route) => !(route in registered));
    expect(
      removed,
      `${removed.join(", ")} is not in the app any more. Remove it from this file.`,
    ).toEqual([]);

    const changed = Object.entries(routesWithoutId)
      .filter(([route, count]) => registered[route] !== count)
      .map(([route, count]) => `${route} (${count} to ${registered[route]})`);
    expect(
      changed,
      `The number of handlers changed on ${changed.join(", ")}. If the new one reaches no user's item, update routesWithoutId. If it does, give it a path of its own.`,
    ).toEqual([]);
  });

  test("no route with a named id is in routesWithoutId", () => {
    const named = Object.keys(routesWithoutId).filter((r) => r.includes(":"));
    expect(
      named,
      `${named.join(", ")} has an id, so it needs a two-user test. Move it to routesWithId.`,
    ).toEqual([]);
  });

  test.each(Object.entries(entryFiles))(
    "%s adds no routes of its own",
    (file, expected) => {
      const code = readFileSync(
        new URL(`../../${file}`, import.meta.url),
        "utf8",
      );
      // Each call that adds to a Hono app, with its first line of arguments
      const calls = code.match(
        /\.(get|post|put|patch|delete|options|query|all|on|use|route|mount|basePath|openapi|notFound|onError)(<.*>)?\(\s*.*/g,
      );
      const found = (calls ?? []).map((call) =>
        call.replace(/\(\s+/, "(").replace(/;$/, ""),
      );
      const added = found.filter((call) => !expected.includes(call));
      expect(
        found,
        `src/server/${file} changed what it adds to the server: ${added.join(" ")}. Routes go in src/server/app.ts, where the tests above see them. For anything else, update entryFiles.`,
      ).toEqual(expected);
    },
  );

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
