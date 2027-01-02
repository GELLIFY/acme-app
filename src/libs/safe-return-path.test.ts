import { beforeEach, describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { safeReturnPath } from "./safe-return-path";

beforeEach(() => {
  window.location.href = "http://localhost:3000/sign-in";
});

describe("safeReturnPath", () => {
  test.each([
    ["todo", "/todo"],
    ["todo?completed=true", "/todo?completed=true"],
    [undefined, "/"],
    ["", "/"],
  ])("%p goes to %p", (returnTo, path) => {
    expect(safeReturnPath(returnTo)).toBe(path);
  });

  test("Rule: After signing in you stay on our site, whatever the link.", async () => {
    // The pieces that can turn a path into another site. Random text almost never does
    const links = fc
      .array(fc.constantFrom("/", "\\", ".", "..", "\t", "a"))
      .map((pieces) => pieces.join(""));

    await fc.assert(
      fc.property(links, (link) => {
        const target = URL.parse(safeReturnPath(link), window.location.origin);
        expect(target?.origin).toBe(window.location.origin);
      }),
      // A fixed seed, so a pull request doesn't fail for a link it didn't break
      { numRuns: 1000, seed: 286 },
    );
  });
});
