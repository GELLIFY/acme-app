import { describe, expect, it } from "bun:test";

import {
  type Answer,
  checkVersion,
  isHealthy,
  readStreamed,
  waitUntilHealthy,
} from "./health";

const good: Answer = { status: 200, body: '{"status":"ok"}' };
const bad: Answer = { status: 500, body: '{"status":"error"}' };

/** Gives these answers one after the other, then the last one forever. */
function answers(...list: Answer[]) {
  let asked = 0;
  return {
    ask: async () => list[Math.min(asked++, list.length - 1)]!,
    asked: () => asked,
  };
}

it("is healthy only with the status and the body", () => {
  expect(isHealthy(good)).toBe(true);
  expect(isHealthy(bad)).toBe(false);
  for (const status of [0, 201, 204, 302, 500, 503]) {
    expect(isHealthy({ ...good, status })).toBe(false);
  }
  // The start page, which the app sends for any other address
  expect(isHealthy({ status: 200, body: "<!doctype html>" })).toBe(false);
  expect(isHealthy({ problem: "timeout" })).toBe(false);
});

describe("waitUntilHealthy", () => {
  it("waits for a few good answers in a row", async () => {
    const { ask, asked } = answers(bad, good, good, { problem: "x" }, good);
    await waitUntilHealthy(ask, { pause: 0 });
    expect(asked()).toBe(7);
  });

  it("gives up and says the last answer", async () => {
    const { ask } = answers(good, bad);
    await expect(
      waitUntilHealthy(ask, { seconds: 0.05, pause: 1 }),
    ).rejects.toThrow('500 {"status":"error"}');
  });
});

describe("checkVersion", () => {
  const quick = { pause: 0 };
  const behind = { cloudFront: true, originSecret: "s" };
  const refused: Answer = { status: 403, body: "Forbidden" };
  /** An app that gives this answer to who comes without the secret. */
  const app = (without: Answer) => async (secret?: string) =>
    secret === "s" ? good : without;

  it("accepts a version that refuses who comes without the secret", async () => {
    await checkVersion(app(refused), behind, quick);
  });

  it.each<[string, Answer]>([
    ["is healthy", good],
    ["shows a page", { status: 200, body: "<!doctype html>" }],
    ["finds nothing", { status: 404, body: "" }],
    ["has an error", bad],
    ["doesn't answer", { problem: "timeout" }],
  ])("refuses one that %s without the secret", async (_, without) => {
    await expect(checkVersion(app(without), behind, quick)).rejects.toThrow(
      "has to answer 403",
    );
  });

  it("refuses one that isn't healthy with the secret", async () => {
    const ask = async () => refused;
    const soon = { pause: 0, seconds: 0.05 };
    await expect(checkVersion(ask, behind, soon)).rejects.toThrow(
      "not healthy",
    );
  });

  it("asks only for health without CloudFront", async () => {
    await checkVersion(async () => good, { cloudFront: false }, quick);
  });
});

describe("readStreamed", () => {
  it("splits what Lambda streams", () => {
    const text = `{"statusCode":200,"headers":{}}${"\0".repeat(8)}{"status":"ok"}`;
    expect(readStreamed(text)).toEqual(good);
  });

  it("doesn't take anything else for an answer", () => {
    expect(readStreamed("")).toEqual({ problem: "an empty answer" });
    expect(readStreamed('{"message":"x"}')).toEqual({
      problem: '{"message":"x"}',
    });
  });
});
