import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { checkNothingLeft, isRoleOf, withoutAccount } from "./leftovers";
import {
  checkClosed,
  checkSignIn,
  checkSite,
  newVisitor,
  signUp,
} from "./trial-checks";

const address = "https://a.cloudfront.net";
const visitor = newVisitor();

/** A stage that works. `broken` replaces the answer for a path. */
function fakeStage(broken: Record<string, () => Response> = {}) {
  return async (url: string, init?: RequestInit) => {
    const { pathname, origin } = new URL(url);
    const headers = new Headers(init?.headers);
    if (broken[pathname]) return broken[pathname]();
    if (pathname === "/") return new Response("<!doctype html><html></html>");
    if (pathname === "/api/auth/get-session") {
      const isIn = headers.get("cookie") === "session=1";
      return Response.json(isIn ? { user: { email: visitor.email } } : null);
    }
    // Better Auth refuses a sign-in from another site
    if (headers.get("origin") !== origin)
      return new Response("", { status: 403 });
    // The browser that the tests stand in for hides this header of a Response
    const answer = new Response("{}");
    answer.headers.getSetCookie = () => ["session=1; Path=/"];
    return answer;
  };
}

describe("checkSite", () => {
  const healthy = async () => ({ status: 200, body: '{"status":"ok"}' });

  it("wants the page and a healthy answer", async () => {
    await checkSite(address, { ask: fakeStage(), health: healthy });
    const broken = { "/": () => new Response("no", { status: 500 }) };
    await expect(
      checkSite(address, { ask: fakeStage(broken), health: healthy }),
    ).rejects.toThrow("The site has to answer 200. It answered 500");
    await expect(
      checkSite(address, {
        ask: fakeStage({ "/": () => new Response("hello") }),
        health: healthy,
      }),
    ).rejects.toThrow("no page");
    const sick = async () => ({ status: 500, body: "" });
    await expect(
      checkSite(address, { ask: fakeStage(), health: sick }),
    ).rejects.toThrow("isn't healthy");
  });
});

describe("checkClosed", () => {
  it("wants 403 everywhere at the function's own address", async () => {
    const closed = async () => new Response("", { status: 403 });
    await checkClosed(address, closed);
    await expect(checkClosed(address, fakeStage())).rejects.toThrow("403");
    // Only one of the two paths is open
    const half = async (url: string) =>
      new Response("", { status: url.endsWith("/api/health") ? 200 : 403 });
    await expect(checkClosed(address, half)).rejects.toThrow("/api/health");
  });
});

describe("signing up and in", () => {
  it("works like in a browser, and asks the app who it is", async () => {
    expect(await signUp(address, visitor, fakeStage())).toBe("session=1");
    await checkSignIn(address, visitor, fakeStage());
  });

  it("stops when a step is refused, or the app knows nobody", async () => {
    const no = () => new Response("no", { status: 500 });
    await expect(
      signUp(address, visitor, fakeStage({ "/api/auth/sign-up/email": no })),
    ).rejects.toThrow("sign-up/email has to answer 200");
    await expect(
      checkSignIn(
        address,
        visitor,
        fakeStage({ "/api/auth/sign-in/email": no }),
      ),
    ).rejects.toThrow("sign-in/email has to answer 200");
    const nobody = { "/api/auth/get-session": () => Response.json(null) };
    await expect(
      checkSignIn(address, visitor, fakeStage(nobody)),
    ).rejects.toThrow("doesn't know who it is");
  });
});

describe("checkNothingLeft", () => {
  const nothing = { byName: [], byTag: [] };

  it("waits for AWS to forget, and then passes", async () => {
    const answers = [
      { byName: [], byTag: ["a"] },
      { byName: ["b"], byTag: [] },
    ];
    let asked = 0;
    await checkNothingLeft(async () => answers[asked++] ?? nothing, {
      pause: 0,
    });
    expect(asked).toBe(3);
  });

  it.each([
    [{ byName: ["database"], byTag: [] }, "database"],
    [{ byName: [], byTag: ["arn:x"] }, "arn:x"],
  ])("fails with what is left", async (left, name) => {
    await expect(
      checkNothingLeft(async () => left, { seconds: 0, pause: 1 }),
    ).rejects.toThrow(name);
  });
});

it("withoutAccount hides the number and leaves digests alone", () => {
  const digest = `sha256:${"123456789012".repeat(5)}abcd`;
  expect(
    withoutAccount(
      `arn:aws:iam::123456789012:role/a 123456789012.dkr ${digest}`,
    ),
  ).toBe(`arn:aws:iam::<account>:role/a <account>.dkr ${digest}`);
});

it("isRoleOf knows a role by the text in infra/stage.yaml, and not one of a longer name", () => {
  const { Resources } = Bun.YAML.parse(
    readFileSync("infra/stage.yaml", "utf8"),
  ) as { Resources: { AppRole: { Properties: { Description: string } } } };
  const Description = Resources.AppRole.Properties.Description.replace(
    "${AWS::StackName}",
    "shop-stage-night-a",
  );
  expect(isRoleOf("shop-stage-night-a", { Description })).toBe(true);
  expect(isRoleOf("shop-stage-night", { Description })).toBe(false);
  expect(isRoleOf("shop-stage-night-a", {})).toBe(false);
});
