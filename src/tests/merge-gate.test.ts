import { expect, test } from "bun:test";

// Throwaway: proves that a red Test check blocks the merge. Never merge this.
test("merge gate blocks a failing test", () => {
  expect(true).toBe(false);
});
