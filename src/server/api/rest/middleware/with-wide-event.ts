import { randomUUID } from "node:crypto";
import { createMiddleware } from "hono/factory";
import { serverLogger } from "@/server/logger";
import { createWideEvent, shouldSample } from "@/server/wide-event";
import type { Context } from "../init";

export const withWideEvent = createMiddleware<Context>(async (ctx, next) => {
  const startTime = Date.now();

  // Initialize the wide event with request context
  const requestId = ctx.req.header("x-request-id") || randomUUID();
  const event = createWideEvent(requestId);
  event.method = ctx.req.method;
  event.path = ctx.req.path;

  // Make the event accessible to handlers
  ctx.set("wideEvent", event);

  try {
    await next();
  } finally {
    event.status_code = ctx.res.status;
    // Hono turns what a handler throws into a response, and keeps it here
    if (ctx.error) {
      const { message, stack, cause, name } = ctx.error;
      event.error = { message, stack, cause, name };
    }
    event.duration_ms = Date.now() - startTime;

    // Emit the wide event
    if (shouldSample(event)) serverLogger.info("wide_event", event);
  }
});
