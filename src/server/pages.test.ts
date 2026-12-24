import { describe, expect, it } from "bun:test";

import vercel from "../../vercel.json";
import { pages } from "./pages";

describe("pages", () => {
  it("sends the same security headers from Vercel as from our own server", async () => {
    const { headers } = await pages.request("/");

    const onVercel =
      vercel.headers.find(({ source }) => source === "/((?!api/).*)")
        ?.headers ?? [];
    expect(onVercel.map(({ key }) => key)).toContain("content-security-policy");
    for (const { key, value } of onVercel) {
      expect(headers.get(key)).toBe(value);
    }
  });

  it("answers 404 for a missing script, not a page", async () => {
    const response = await pages.request("/assets/gone.js");

    expect(response.status).toBe(404);
  });
});
