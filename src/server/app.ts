import { httpInstrumentationMiddleware } from "@hono/otel";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { secureHeaders } from "hono/secure-headers";
import { serverLogger } from "@/server/logger";
import { routers as rest } from "./api/rest/init";
import { telemetry } from "./api/telemetry";
import { auth } from "./auth";
import { db } from "./db";
import { checkHealth } from "./services/health-service";

/**
 * Everything under `/api`, as a standard `fetch` handler that runs on any platform.
 * `index.ts` puts it on Node together with the built pages. In development Vite
 * serves the pages and calls this.
 */
export const app = new Hono()
  .use(
    httpInstrumentationMiddleware({
      // Links in emails carry one-time tokens in the query string
      getUrlFull: (c) => {
        const { origin, pathname } = new URL(c.req.url);
        return origin + pathname;
      },
    }),
  )
  .use(compress())
  .use(secureHeaders())
  .on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw))
  .get("/api/health", async (c) => {
    try {
      await checkHealth(db);
      return c.json({ status: "ok" });
    } catch (error) {
      serverLogger.error("Health check failed", error as Error);
      return c.json({ status: "error" }, 500);
    }
  })
  .route("/api", telemetry)
  .route("/api/rest", rest)
  .all("/api/*", (c) => c.json({ message: "Not found" }, 404));

export default app;
