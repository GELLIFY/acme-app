import { describe, expect, it } from "bun:test";

import { readProxy, visitorAddress } from "@/server/visitor";
import { appVariables } from "./stage-settings";

const known = {
  stage: "try-1",
  digest: `sha256:${"a".repeat(64)}`,
  address: "https://example.lambda-url.eu-central-1.on.aws",
  host: "database.example",
};

describe("the visitor's address on a stage", () => {
  it("is the one Lambda saw, whatever the caller says", () => {
    const { TRUST_PROXY } = appVariables({}, known);
    const headers = new Headers({
      "x-forwarded-for": "203.0.113.66",
      // The adapter writes it over what the caller sent
      "x-amzn-request-context": JSON.stringify({
        http: { sourceIp: "198.51.100.7" },
      }),
    });
    expect(visitorAddress(readProxy(TRUST_PROXY), headers, "127.0.0.1")).toBe(
      "198.51.100.7",
    );
  });

  it("is read where the stage's own setting says", () => {
    const settings = { TRUST_PROXY: "x-viewer-ip" };
    expect(appVariables(settings, known).TRUST_PROXY).toBe("x-viewer-ip");
  });
});
