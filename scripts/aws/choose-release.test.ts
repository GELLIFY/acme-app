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

  it("keeps two releases of one commit apart", () => {
    const newer = { id: "aaaaaaa-new2", version: "5" };
    const older = { id: "aaaaaaa-old1", version: "4" };
    const twice = [newest, newer, older];

    expect(chooseRelease(twice, newest, "aaaaaaa-old1")).toBe(older);
    expect(chooseRelease(twice, newer, "aaaaaaa-old1")).toBe(older);
    expect(() => chooseRelease(twice, older, "aaaaaaa-old1")).toThrow(
      "aaaaaaa-old1 is already live",
    );
    // Only the commit: the newest of its releases
    expect(chooseRelease(twice, newest, "aaaaaaa")).toBe(newer);
    expect(chooseRelease(twice, older, "aaaaaaa")).toBe(newer);
    // A wrong id must not end up at another release of the commit
    expect(() => chooseRelease(twice, newest, "aaaaaaa-typo")).toThrow(
      "There is no release aaaaaaa-typo",
    );
  });

  // docs/agents/aws.md uses it to try the sign-in without changing production
  it("never finds a release called none", () => {
    for (const current of [newest, middle, oldest, undefined]) {
      expect(() => chooseRelease(releases, current, "none")).toThrow(
        "There is no release none",
      );
    }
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
