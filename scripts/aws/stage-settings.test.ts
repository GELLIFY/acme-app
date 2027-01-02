import { describe, expect, it } from "bun:test";

import { letIn, readFront } from "@/server/front";
import { healthEvent } from "./health";
import { appVariables, fitsSite, planSecrets } from "./stage-settings";

const known = {
  stage: "try-1",
  digest: `sha256:${"a".repeat(64)}`,
  address: "https://example.lambda-url.eu-central-1.on.aws",
  cloudFront: false,
  host: "database.example",
};
const behind = {
  ...known,
  address: "https://example.cloudfront.net",
  cloudFront: true,
};
const ORIGIN_SECRET = "the secret";

/** What the app does with a request when it has these variables: the visitor it sees, or "refused". */
function visitor(
  variables: Record<string, string>,
  headers: Record<string, string>,
) {
  const sent = new Headers(headers);
  return letIn(readFront(variables), sent, "127.0.0.1")
    ? sent.get("x-forwarded-for")
    : "refused";
}

// The adapter writes it over what the caller sent
const fromLambda = JSON.stringify({ http: { sourceIp: "198.51.100.7" } });

describe("a stage without CloudFront", () => {
  it("sees the visitor that Lambda saw, whatever the caller says", () => {
    const headers = {
      "x-forwarded-for": "203.0.113.66",
      "x-viewer-ip": "203.0.113.66",
      "x-amzn-request-context": fromLambda,
    };
    expect(visitor(appVariables({}, known), headers)).toBe("198.51.100.7");
  });

  it("gets the function's address and no secret", () => {
    const variables = appVariables({}, known);
    expect(variables.BETTER_AUTH_URL).toBe(known.address);
    expect(variables).not.toHaveProperty("ORIGIN_SECRET");
  });
});

it("gets no release with a secret that nobody would send", () => {
  expect(() => appVariables({ ORIGIN_SECRET }, known)).toThrow("--cloudfront");
});

describe("a stage behind CloudFront", () => {
  const variables = appVariables({ ORIGIN_SECRET }, behind);

  it("sees the visitor that CloudFront saw, whatever the caller says", () => {
    const headers = {
      "x-origin-secret": ORIGIN_SECRET,
      "x-viewer-ip": "198.51.100.8",
      "x-forwarded-for": "203.0.113.66",
      "x-amzn-request-context": fromLambda,
    };
    expect(visitor(variables, headers)).toBe("198.51.100.8");
    expect(variables.BETTER_AUTH_URL).toBe(behind.address);
  });

  it("refuses who doesn't come through it", () => {
    const headers = { "x-viewer-ip": "198.51.100.8" };
    expect(visitor(variables, headers)).toBe("refused");
    expect(
      visitor(variables, { ...headers, "x-origin-secret": "another" }),
    ).toBe("refused");
  });

  it("lets in the release's own check, which has the secret", () => {
    const { headers } = healthEvent(variables.ORIGIN_SECRET);
    expect(visitor(variables, headers)).not.toBe("refused");
    expect(visitor(variables, healthEvent().headers)).toBe("refused");
  });

  it("gets no release without the secret, which would open it to everyone", () => {
    expect(() => appVariables({}, behind)).toThrow("no ORIGIN_SECRET");
  });
});

it.each([known, behind])("lets the stage's own TRUST_PROXY win", (site) => {
  const settings = {
    ...(site.cloudFront && { ORIGIN_SECRET }),
    TRUST_PROXY: "x-other-ip",
  };
  expect(appVariables(settings, site).TRUST_PROXY).toBe("x-other-ip");
});

describe("planSecrets", () => {
  const names = (settings: Record<string, string>, cloudFront: boolean) =>
    Object.keys(planSecrets(settings, { cloudFront }).created);

  it("makes only what is missing, and CloudFront's only with CloudFront", () => {
    expect(names({}, false)).toEqual(["BETTER_AUTH_SECRET"]);
    expect(names({}, true)).toEqual(["BETTER_AUTH_SECRET", "ORIGIN_SECRET"]);
    expect(names({ BETTER_AUTH_SECRET: "a" }, false)).toEqual([]);
    expect(names({ BETTER_AUTH_SECRET: "a", ORIGIN_SECRET }, true)).toEqual([]);
  });

  it("makes another one each time, which the app can read", () => {
    const make = () => planSecrets({}, { cloudFront: true }).originSecret;
    expect(make()).toMatch(/^[0-9a-f]{64}$/);
    expect(make()).not.toBe(make());
  });

  it("gives CloudFront the secret the app will ask for, and nothing without CloudFront", () => {
    const { created, originSecret } = planSecrets({}, { cloudFront: true });
    expect(originSecret).toBe(created.ORIGIN_SECRET);
    // Also one that somebody changed by hand
    expect(
      planSecrets({ ORIGIN_SECRET }, { cloudFront: true }).originSecret,
    ).toBe(ORIGIN_SECRET);
    expect(planSecrets({ ORIGIN_SECRET }, { cloudFront: false })).toMatchObject(
      { originSecret: undefined },
    );
  });
});

// What `back` asks before it gives visitors an earlier version
describe("whether an earlier version fits the stage", () => {
  const settings = { ORIGIN_SECRET };

  it("fits when it was released behind the same CloudFront", () => {
    const earlier = appVariables(settings, behind);
    expect(fitsSite(earlier, behind, settings)).toBe(true);
  });

  it("doesn't when it was released before CloudFront, or with another secret", () => {
    const before = appVariables({}, known);
    expect(fitsSite(before, behind, settings)).toBe(false);
    const other = appVariables({ ORIGIN_SECRET: "old" }, behind);
    expect(fitsSite(other, behind, settings)).toBe(false);
  });

  // It would refuse every sign-in
  it("doesn't when it was released at another address", () => {
    const address = "https://old.cloudfront.net";
    const moved = appVariables(settings, { ...behind, address });
    expect(fitsSite(moved, behind, settings)).toBe(false);
  });

  it("always does without CloudFront, as before", () => {
    expect(fitsSite({}, known, {})).toBe(true);
  });
});
