import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { testClient } from "hono/testing";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { user } from "@/server/db/schema/auth-schema";
import { expandRoles } from "@/shared/permissions";
import { requestWithCookies } from "../../../../tests/http";
import type { Context } from "../init";
import { withAuth } from "./auth";

// Created before each test by src/tests/testing-db.ts
const userId = "00000000-0000-0000-0000-000000000000";

/** Sign up a real user and return its id with the signed session cookie. */
async function signUp() {
  const { headers, response } = await auth.api.signUpEmail({
    body: {
      email: "session@example.com",
      name: "Session User",
      password: "a-long-test-password",
    },
    returnHeaders: true,
  });
  const cookie = headers
    .getSetCookie()
    .map((value) => value.split(";")[0] ?? "")
    .find((value) => value.includes("session_token="));
  if (!cookie) throw new Error("Sign up did not set a session cookie");

  const separator = cookie.indexOf("=");
  return {
    userId: response.user.id,
    cookies: { [cookie.slice(0, separator)]: cookie.slice(separator + 1) },
  };
}

describe("withAuth middleware", () => {
  const createProtectedApp = () => {
    const app = new Hono<Context>().use(withAuth).get("/secure", (c) =>
      c.json({
        userId: c.get("userId"),
        permissions: c.get("permissions"),
      }),
    );

    return app;
  };

  test("authenticates using a session cookie", async () => {
    const session = await signUp();

    const res = await createProtectedApp().request(
      requestWithCookies("/secure", session.cookies),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      userId: session.userId,
      permissions: expandRoles("user"),
    });
  });

  test("a user without a role gets the permissions of a normal user", async () => {
    const session = await signUp();
    await db
      .update(user)
      .set({ role: null })
      .where(eq(user.id, session.userId));

    const res = await createProtectedApp().request(
      requestWithCookies("/secure", session.cookies),
    );

    expect(await res.json()).toMatchObject({
      permissions: expandRoles("user"),
    });
  });

  test("enters the session branch for the plain cookie name", async () => {
    const app = createProtectedApp();
    const res = await app.request(
      requestWithCookies("/secure", {
        "better-auth.session_token": "invalid-token",
      }),
    );
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("Invalid or expired session token");
  });

  test("enters the session branch for the __Secure- prefixed cookie name", async () => {
    const app = createProtectedApp();
    const res = await app.request(
      requestWithCookies("/secure", {
        "__Secure-better-auth.session_token": "invalid-token",
      }),
    );
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("Invalid or expired session token");
  });

  test("authenticates using an API key header", async () => {
    const { key } = await auth.api.createApiKey({ body: { userId } });

    const res = await createProtectedApp().request("/secure", {
      headers: { "x-api-key": key },
    });

    expect(res.status).toBe(200);
    // The key's own permissions, not everything its owner can do
    expect(await res.json()).toEqual({
      userId,
      permissions: { todo: ["create"] },
    });
  });

  test("returns 401 when API key is invalid", async () => {
    const res = await createProtectedApp().request("/secure", {
      headers: { "x-api-key": "not-a-real-key" },
    });

    expect(res.status).toBe(401);
  });

  test("ignores identity passed through bindings when credentials are missing", async () => {
    const res = await createProtectedApp().request("/secure", undefined, {
      userId,
      permissions: expandRoles("admin"),
    });

    expect(res.status).toBe(401);
  });

  test("returns 401 when no credentials are provided", async () => {
    const app = createProtectedApp();
    const client = testClient(app);

    const response = await client.secure.$get();

    expect(response.status).toBe(401);
  });
});
