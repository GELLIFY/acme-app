import { beforeEach, describe, expect, test } from "bun:test";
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

  test.each([
    "/evil.example",
    "\\evil.example",
    "/\\evil.example",
    "x/..//evil.example",
    "\t/evil.example",
  ])("%p does not leave the site", (returnTo) => {
    const target = new URL(safeReturnPath(returnTo), window.location.origin);
    expect(target.origin).toBe(window.location.origin);
  });
});
