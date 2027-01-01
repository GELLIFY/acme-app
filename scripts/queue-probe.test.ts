import { expect, test } from "bun:test";
import { existsSync } from "node:fs";

// Throwaway probe, never meant to land: true on main today, false once #208 is in.
test("the pnpm version check is not there yet", () => {
  expect(existsSync(`${import.meta.dir}/checks/pnpm-version.ts`)).toBe(false);
});
