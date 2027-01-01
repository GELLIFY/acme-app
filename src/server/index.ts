import { flushTelemetry } from "./instrumentation";

import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { Hono } from "hono";
import { env } from "@/env";
import { app } from "./app";
import { db } from "./db";
import { hasOriginSecret } from "./origin-secret";
import { pages } from "./pages";
import { createSender, sendBeforeEnd } from "./send-before-end";
import { readProxy, visitorAddress } from "./visitor";

const proxy = readProxy(env.TRUST_PROXY);
// A number also where the checks of src/env.ts are off
const flushLimit = Number(env.TELEMETRY_FLUSH_MS ?? 0);
const sendTelemetry = createSender(flushTelemetry, flushLimit);

/** What docs/agents/build.md calls the contract of the image: the same code behind any platform. */
const site = new Hono()
  .use(async (c, next) => {
    const { headers } = c.req.raw;
    if (!hasOriginSecret(env.ORIGIN_SECRET, c.req.header("x-origin-secret"))) {
      return c.json({ message: "Forbidden" }, 403);
    }
    headers.delete("x-origin-secret");

    // Better Auth limits sign-in attempts per address, and looks for it in this header. Always
    // written here, because a caller can send it too
    const { address } = getConnInfo(c).remote;
    const visitor = visitorAddress(proxy, headers, address);
    if (visitor) headers.set("x-forwarded-for", visitor);
    else headers.delete("x-forwarded-for");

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
