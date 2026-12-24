import { getSessionCookie } from "better-auth/cookies";
import type { Context as HonoContext } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { auth } from "@/server/auth";
import { expandRoles, ROLES, type Role } from "@/shared/permissions";
import type { Context } from "../init";

function addUserToEvent(
  c: HonoContext<Context>,
  user: Record<string, unknown>,
) {
  const event = c.get("wideEvent");
  if (event) event.user = user;
}

/**
 * Authenticates the request using either a session cookie or a Bearer token.
 *
 * - If a valid session cookie is present, retrieves and validates the session.
 * - If not, attempts to authenticate using a Bearer token in the Authorization header.
 * - On successful authentication, attaches the session to the request context as "session".
 * - Throws HTTP 401 Unauthorized if authentication fails or required tokens are missing.
 *
 * @param c - The Hono context object.
 * @param next - The next middleware function.
 * @returns The next middleware invocation if authentication succeeds; otherwise, throws an HTTPException.
 */
export const withAuth = createMiddleware<Context>(async (c, next) => {
  // 1. Handle authentication with session cookie
  const sessionToken = getSessionCookie(c.req.raw);

  if (sessionToken) {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });

    if (!session) {
      throw new HTTPException(401, {
        message: "Invalid or expired session token",
      });
    }

    // Set session on context
    c.set("userId", session.user.id);
    // Better Auth treats a user without a role as a normal user
    const role = (session.user.role ?? ROLES.USER) as Role;
    c.set("permissions", expandRoles(role));
    addUserToEvent(c, { id: session.user.id, role: session.user.role });
    return await next();
  }

  // 2. Handle authentication with api-key
  const apiKey = c.req.header("x-api-key");

  if (apiKey) {
    const data = await auth.api.verifyApiKey({
      body: {
        key: apiKey,
      },
    });

    if (!data.valid || data.error || !data.key) {
      throw new HTTPException(401, {
        message:
          (data.error?.message as string) ?? "Invalid or expired api-key",
      });
    }

    // Set session on context
    c.set("userId", data.key.referenceId);
    c.set("permissions", data.key.permissions ?? {});
    addUserToEvent(c, { id: data.key.referenceId, api_key: data.key.id });
    return await next();
  }

  // 4. No authentication provided
  throw new HTTPException(401, { message: "Invalid authorization" });
});
