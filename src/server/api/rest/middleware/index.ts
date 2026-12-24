import { getSessionCookie } from "better-auth/cookies";
import type { MiddlewareHandler } from "hono";
import { rateLimiter } from "hono-rate-limiter";
import type { Context } from "../init";
import { withAuth } from "./auth";
import { withDatabase } from "./db";
import { withWideEvent } from "./with-wide-event";

/**
 * Public endpoint middleware - only attaches database with smart routing
 * No authentication required
 */
export const publicMiddleware: MiddlewareHandler<Context>[] = [
  withWideEvent,
  withDatabase,
];

/**
 * Protected endpoint middleware - requires authentication
 * Comes after publicMiddleware, which already logs and sets the database
 */
export const protectedMiddleware: MiddlewareHandler<Context>[] = [
  withAuth,
  rateLimiter({
    windowMs: 10 * 60 * 1000, // 10 minutes
    limit: 100,
    keyGenerator: (c) => {
      return c.get("userId");
    },
    // For API keys. The app's own pages call these routes too, with a session
    // cookie, and a user clicking around would reach the limit.
    skip: (c) => Boolean(getSessionCookie(c.req.raw)),
    statusCode: 429,
    message: "Rate limit exceeded",
  }),
];
