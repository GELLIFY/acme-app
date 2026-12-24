import { SpanStatusCode, trace } from "@opentelemetry/api";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type * as z from "zod";
import { serverLogger } from "@/server/logger";
import {
  browserErrorReportSchema,
  browserLogsSchema,
} from "@/shared/validators/telemetry.schema";

const tooLarge = (c: Context) => c.json({ error: "Payload too large" }, 413);

/** The parsed body, or null when it is not what the schema expects. */
async function parseBody<T extends z.ZodType>(c: Context, schema: T) {
  const body: unknown = await c.req.json().catch(() => null);
  return schema.safeParse(body).data ?? null;
}

/** Logs and errors sent by the browser. Public, because signed-out pages fail too. */
export const telemetry = new Hono()
  .post(
    "/logs",
    bodyLimit({ maxSize: 256_000, onError: tooLarge }),
    async (c) => {
      const logs = await parseBody(c, browserLogsSchema);
      if (!logs) return c.json({ error: "Invalid logs payload" }, 400);

      for (const { level, message, context, error } of logs) {
        // Enrich with server-side context
        const enriched = {
          ...context,
          source: "browser", // Flag this log as coming from the client
          userAgent: c.req.header("user-agent"),
          referer: c.req.header("referer"),
        };

        if (level === "error") {
          serverLogger.error(message, error && toError(error), enriched);
        } else {
          serverLogger[level](message, enriched);
        }
      }

      return c.json({ success: true, processed: logs.length });
    },
  )
  .post(
    "/rum/errors",
    bodyLimit({ maxSize: 64_000, onError: tooLarge }),
    async (c) => {
      const report = await parseBody(c, browserErrorReportSchema);
      if (!report)
        return c.json({ error: "Invalid error report payload" }, 400);

      trace
        .getTracer("Error Boundary")
        .startActiveSpan("Error Boundary", (span) => {
          const { name, message, stack = "" } = toError(report);
          span.recordException({ name, message, stack });
          span.setAttribute("stackTrace", stack);
          span.setAttribute("errorMessage", message);
          span.setAttribute("errorName", name);
          span.setStatus({ code: SpanStatusCode.ERROR });
          span.end();
        });

      return c.json({ success: true });
    },
  );

/** Rebuild an error that arrived as JSON. */
function toError({
  name = "Error",
  message,
  stack,
}: z.infer<typeof browserErrorReportSchema>): Error {
  const error = new Error(message);
  error.name = name;
  error.stack = stack;
  return error;
}
