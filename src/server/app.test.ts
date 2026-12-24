import { describe, expect, it } from "bun:test";

import { app } from "./app";

const post = (path: string, body: string) =>
  app.request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": String(body.length),
    },
    body,
  });

describe("app", () => {
  it("answers unknown API paths with JSON, not a page", async () => {
    const response = await app.request("/api/nope");

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
  });

  it("refuses the REST API without a login", async () => {
    const response = await app.request("/api/rest/todos");

    expect(response.status).toBe(401);
  });

  it("checks what the browser reports before logging it", async () => {
    const entry = { timestamp: "now", level: "info", message: "hello" };

    expect((await post("/api/logs", JSON.stringify([entry]))).status).toBe(200);
    expect((await post("/api/logs", '[{"level":"boom"}]')).status).toBe(400);
    expect((await post("/api/logs", "not json")).status).toBe(400);
    expect((await post("/api/rum/errors", '{"message":"x"}')).status).toBe(200);
  });

  it("refuses reports that are too large", async () => {
    const huge = JSON.stringify({ message: "x".repeat(70_000) });

    expect((await post("/api/rum/errors", huge)).status).toBe(413);
  });
});
