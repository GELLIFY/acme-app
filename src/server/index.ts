import { flushTelemetry } from "./instrumentation";

import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { Hono } from "hono";
import { env } from "@/env";
import { app } from "./app";
import { db } from "./db";
import { letIn, readFront } from "./front";
import { pages } from "./pages";
import { createSender, sendBeforeEnd } from "./send-before-end";

const front = readFront(env);
// A number also where the checks of src/env.ts are off
const flushLimit = Number(env.TELEMETRY_FLUSH_MS ?? 0);
const sendTelemetry = createSender(flushTelemetry, flushLimit);

/** What docs/agents/build.md calls the contract of the image: the same code behind any platform. */
const site = new Hono()
  .use(async (c, next) => {
    const { address } = getConnInfo(c).remote;
    if (!letIn(front, c.req.raw.headers, address)) {
      return c.json({ message: "Forbidden" }, 403);
    }

    await next();

    // The span of the request has ended by now: it covers the handler, not the sending of the body
    if (flushLimit > 0) {
      c.res = await sendBeforeEnd(c.res, sendTelemetry, {
        withoutBody: c.req.method === "HEAD",
      });
    }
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
