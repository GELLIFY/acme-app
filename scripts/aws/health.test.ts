import { describe, expect, it } from "bun:test";

import {
  type Answer,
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
