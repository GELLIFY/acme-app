import { describe, expect, it } from "bun:test";

import { chooseRelease } from "./choose-release";

const [newest, middle, oldest] = [
  { id: "ccccccc-3", version: "10" },
  { id: "bbbbbbb-2", version: "9" },
  { id: "aaaaaaa-1", version: "2" },
];
const releases = [newest, middle, oldest];

describe("chooseRelease", () => {
  it("goes back to the release before the current one", () => {
    expect(chooseRelease(releases, newest, "")).toBe(middle);
    // After a rollback, the newest is the broken one
    expect(chooseRelease(releases, middle, "")).toBe(oldest);
  });

  it("finds a release by its id or commit", () => {
    expect(chooseRelease(releases, newest, "aaaaaaa-1")).toBe(oldest);
    expect(chooseRelease(releases, newest, "aaaaaaa0123456789")).toBe(oldest);
  });

  it("refuses when there is nothing to go back to", () => {
    expect(() => chooseRelease(releases, oldest, "")).toThrow("no earlier");
    expect(() => chooseRelease(releases, undefined, "")).toThrow("no earlier");
    expect(() => chooseRelease(releases, newest, "ddddddd")).toThrow(
      "There is no release",
    );
    expect(() => chooseRelease(releases, newest, "ccccccc")).toThrow(
      "already live",
    );
  });
});
