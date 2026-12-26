import { flushTelemetry } from "./instrumentation";

import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { Hono } from "hono";
import { app } from "./app";
import { db } from "./db";
import { pages } from "./pages";

const site = new Hono()
  // Better Auth limits sign-in attempts per address, and looks for it in this header.
  // Without a proxy that sends it, all visitors together would share one limit.
  .use(async (c, next) => {
    const { address } = getConnInfo(c).remote;
    if (address && !c.req.header("x-forwarded-for")) {
      c.req.raw.headers.set("x-forwarded-for", address);
    }
    await next();
  })
  .route("/", app)
  .route("/", pages);

const server = serve(
  {
    fetch: site.fetch,
    port: Number(process.env.PORT ?? 3000),
  },
  ({ port }) => console.log(`Ready on port ${port}`),
);

// Finish the requests in progress when the platform stops the container
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(() => {
      void Promise.allSettled([db.$client.end(), flushTelemetry()]).finally(
        () => process.exit(0),
      );
    });
  });
}
