import { describe, expect, it } from "bun:test";

import {
  historyAfterRelease,
  readHistory,
  stepBack,
  writeHistory,
} from "./history";

const first = { version: "2", digest: "sha256:a" };
const second = { version: "3", digest: "sha256:b" };

describe("the history in the description", () => {
  it("comes back as it was written", () => {
    for (const versions of [[], ["3"], ["12", "9", "2"]]) {
      expect(readHistory(writeHistory(versions))).toEqual(versions);
    }
  });

  it("knows a stage that never had a release from one with nothing before", () => {
    expect(readHistory(undefined)).toBeUndefined();
    expect(readHistory("")).toBeUndefined();
    expect(readHistory(writeHistory([]))).toEqual([]);
  });

  it("keeps the newest ones, within the 256 characters of AWS", () => {
    const many = Array.from({ length: 50 }, (_, i) => String(123_456 - i));
    const text = writeHistory(many);
    expect(text.length).toBeLessThanOrEqual(256);
    expect(readHistory(text)).toEqual(many.slice(0, 10));
  });
});

describe("historyAfterRelease", () => {
  it("adds the version that was live", () => {
    expect(
      historyAfterRelease(second, ["2"], { version: "5", digest: "sha256:c" }),
    ).toEqual(["3", "2"]);
  });

  it("starts empty, because the version a stage is created with never worked", () => {
    expect(
      historyAfterRelease(
        { version: "1", digest: "sha256:b" },
        undefined,
        first,
      ),
    ).toEqual([]);
  });

  it("doesn't count the same image again", () => {
    expect(
      historyAfterRelease(second, ["2"], { ...second, version: "4" }),
    ).toEqual(["2"]);
  });
});

describe("stepBack", () => {
  it("goes to the version before, and then to the one before that", () => {
    const once = stepBack(["3", "2"]);
    expect(once).toEqual({ version: "3", history: ["2"] });
    expect(stepBack(once.history)).toEqual({ version: "2", history: [] });
  });

  it("refuses when there is nothing before", () => {
    expect(() => stepBack([])).toThrow("no earlier image");
    expect(() => stepBack(undefined)).toThrow("no earlier image");
  });
});
