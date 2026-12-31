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

/** The apps whose routes the test can read, and where to look for them. */
const servers = {
  app: { routes: app.routes, file: "src/server/app.ts or a router it mounts" },
  pages: { routes: pages.routes, file: "src/server/pages.ts" },
};

type Server = keyof typeof servers;

/**
 * Paths with a wildcard that reach no user's item, and how many handlers and
 * middleware each app has there. The number makes a new one on the same path
 * fail the test. Change it only after checking that it reaches no user's item.
 */
const routesWithoutId: Record<string, Partial<Record<Server, number>>> = {
  // Middleware
  "ALL /*": { app: 3, pages: 3 },
  "ALL /api/rest/*": { app: 6 },
  // The 404 for unknown paths
  "ALL /api/*": { app: 1 },
  // Better Auth's own routes: the library checks who is asking
  "GET /api/auth/*": { app: 1 },
  "POST /api/auth/*": { app: 1 },
  // The files Vite built, the same for everyone
  "ALL /assets/*": { pages: 2 },
  "GET /*": { pages: 1 },
};

/**
 * What the files that start the server add to it. Importing them would start
 * it, so the test reads their code instead. It sees the calls in these files,
 * not what a middleware does inside or what another file adds.
 */
const entryFiles: Record<string, string[]> = {
  "index.ts": [".use(middleware)", '.route("/", app)', '.route("/", pages)'],
  "lambda.ts": [".use(middleware)", '.route("/", app)'],
  "handler.ts": [],
};

/** All that `entryFiles` may list, so that a route can't be allowed there. */
const allowedInEntryFiles = [
  ".use(middleware)",
  '.route("/", app)',
  '.route("/", pages)',
];

/** The calls in the code of an entry file that add something to a Hono app. */
function callsOnHono(code: string) {
  const call =
    /(?=\.(?:get|post|put|patch|delete|options|query|all|on|use|route|mount|basePath|openapi|notFound|onError)\()/;
  return (
    // Removes the comments, and puts a chain of calls at the start of the line.
    // Without the option it also removes the code that can't run in a test,
    // such as a route added only in production
    new Bun.Transpiler({ loader: "ts", deadCodeElimination: false })
      .transformSync(code)
      .split("\n")
      // Indented lines are inside a function or a block. There, only calls on
      // the apps themselves or with a path count
      .filter((line) => /^\S|\b(site|app|pages)\.|new Hono\(|"[/*]/.test(line))
      .flatMap((line) => line.split(call).slice(1))
      .map((text) =>
        text
          .replace(/;$/, "")
          .replace(/^\.use\((async )?\([\w, ]*\) => \{$/, ".use(middleware)"),
      )
  );
}

/** Middleware for every path. With a path, `.use` can answer like a route. */
const isMiddleware = (call: string) => /^\.use\((?!["'`])/.test(call);

describe("a user cannot reach another user's data", () => {
  test("every route with an id is in routesWithId", () => {
    // A route is registered once for each of its middleware
    const registered: Record<string, Partial<Record<Server, number>>> = {};
    const names = Object.keys(servers) as Server[];
    for (const name of names) {
      for (const { method, path } of servers[name].routes) {
        if (!/[:*]/.test(path)) continue;
        const counts = (registered[`${method} ${path}`] ??= {});
        counts[name] = (counts[name] ?? 0) + 1;
      }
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

    const changed = Object.entries(routesWithoutId).flatMap(([route, counts]) =>
      names
        .map((name) => ({
          file: servers[name].file,
          before: counts[name] ?? 0,
          now: registered[route]?.[name] ?? 0,
        }))
        .filter(({ before, now }) => before !== now)
        .map(
          ({ file, before, now }) =>
            `${route} in ${file} (${before} to ${now})`,
        ),
    );
    expect(
      changed,
      `The number of handlers and middleware changed on ${changed.join(", ")}. Update routesWithoutId, but if one was added, first check that it reaches no user's item. If it does reach one, give it a path of its own.`,
    ).toEqual([]);
  });

  test("no route with a named id is in routesWithoutId", () => {
    const named = Object.keys(routesWithoutId).filter((r) => r.includes(":"));
    expect(
      named,
      `${named.join(", ")} has an id, so it needs a two-user test. Move it to routesWithId.`,
    ).toEqual([]);
  });

  test("entryFiles lists only middleware and the apps the tests read", () => {
    const refused = Object.values(entryFiles)
      .flat()
      .filter((call) => !allowedInEntryFiles.includes(call));
    expect(
      refused,
      `entryFiles can't list ${refused.join(" ")}. A route goes in src/server/app.ts, where the tests above see it. For middleware, first check that it reaches no user's item, then add it to allowedInEntryFiles too.`,
    ).toEqual([]);
  });

  test.each(Object.entries(entryFiles))(
    "%s adds no routes of its own",
    (file, expected) => {
      const found = callsOnHono(
        readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"),
      );
      const routes = (calls: string[]) => calls.filter((c) => !isMiddleware(c));
      const advice = Bun.deepEquals(routes(found), routes(expected))
        ? "Only middleware changed: check that it reaches no user's item, then update entryFiles and allowedInEntryFiles."
        : "Routes go in src/server/app.ts, where the tests above see them.";
      expect(
        found,
        `src/server/${file} should add ${expected.join(" ") || "nothing"} to the server, in this order, but adds ${found.join(" ") || "nothing"}. ${advice}`,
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

describe("callsOnHono", () => {
  const added = '.get("/files/:id", handler)';

  test.each([
    ["a chain", `const site = new Hono()\n  .get("/files/:id", handler);`],
    ["a call over several lines", `site.get(\n  "/files/:id",\n  handler,\n);`],
    [
      "a block that runs only in production",
      `if (process.env.NODE_ENV === "production") {\n  site${added};\n}`,
    ],
    [
      "a block that runs only in tests",
      `if (process.env.NODE_ENV === "test") {\n  site${added};\n}`,
    ],
    [
      "an if on one line",
      `if (process.env.NODE_ENV === "production") site${added};`,
    ],
    [
      "a helper with its own name for the app",
      `function addFiles(s: typeof site) {\n  s${added};\n}\naddFiles(site);`,
    ],
    [
      "a loop with its own name for the app",
      `for (const server of [site]) {\n  server${added};\n}`,
    ],
  ])("sees a route in %s", (_, code) => {
    expect(callsOnHono(code)).toEqual([added]);
  });

  test("sees middleware and mounted apps in order", () => {
    const code = `const site = new Hono()
      .use(async (c, next) => { await next(); })
      .use(compress())
      .use("/files/:id", handler)
      .route("/", app);`;

    expect(callsOnHono(code)).toEqual([
      ".use(middleware)",
      ".use(compress())",
      '.use("/files/:id", handler)',
      '.route("/", app)',
    ]);
  });

  test.each([
    ["a comment", `// site${added}\n/* .use( */\nrun(); // app${added}`],
    [
      "the body of a middleware",
      `const site = new Hono().use(async (ctx, next) => {
        ctx.req.raw.headers.get("x-name");
        ctx.req.raw.headers.delete("x-name");
        ctx.req.query("name"); // .get(
        await next();
      });`,
    ],
    [
      "a signal handler",
      `for (const signal of ["SIGINT"]) {\n  process.on(signal, stop);\n}`,
    ],
  ])("sees no route in %s", (_, code) => {
    expect(callsOnHono(code).filter((c) => !isMiddleware(c))).toEqual([]);
  });
});
