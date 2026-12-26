import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { pages } from "./pages";

// CloudFront serves the pages on AWS, and names some headers in its own way
const onAws: Record<string, string> = {
  "referrer-policy": "ReferrerPolicy: no-referrer",
  "strict-transport-security": "# max-age=15552000; includeSubDomains",
  "x-content-type-options": "# nosniff",
  "x-frame-options": "FrameOption: SAMEORIGIN",
  "x-xss-protection":
    "XSSProtection: { Protection: false, Override: true } # 0",
};

describe("pages", () => {
  it("sends the same security headers from AWS as from our own server", async () => {
    const { headers } = await pages.request("/");
    const template = readFileSync(
      new URL("../../infra/template.yaml", import.meta.url),
      "utf8",
    );
    // One for production and one for previews
    const policies = template
      .split("Type: AWS::CloudFront::ResponseHeadersPolicy")
      .slice(1);
    expect(policies).toHaveLength(2);

    const names = [...headers.keys()]
      .map((name) => name.toLowerCase())
      .filter(
        (name) =>
          !/^(content-type|content-length|vary|cache-control)$/.test(name),
      );
    expect(names).toContain("content-security-policy");
    for (const policy of policies) {
      for (const name of names) {
        const value = headers.get(name) ?? "";
        const line = onAws[name];
        if (line) expect(line).toContain(expected(name, value));
        expect(policy).toContain(line ?? value);
      }
    }
  });

  it("answers 404 for a missing script, not a page", async () => {
    const response = await pages.request("/assets/gone.js");

    expect(response.status).toBe(404);
  });
});

/** So a new value on our server fails the test, even if AWS writes it differently. */
const expected = (name: string, value: string) =>
  name === "x-xss-protection" ? `# ${value}` : value;
