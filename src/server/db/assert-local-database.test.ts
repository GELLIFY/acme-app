import { describe, expect, test } from "bun:test";
import { assertLocalDatabase } from "./assert-local-database";

const remote = "postgres://user:secret@db.example.com:5432/app";

describe("assertLocalDatabase", () => {
  test.each([
    "postgres://postgres:postgres@localhost:5432/main_feature",
    "postgres://postgres:postgres@127.0.0.1:5432/main",
    "postgres://postgres:postgres@[::1]:5432/main",
  ])("allows %s", (url) => {
    expect(() => assertLocalDatabase(url, undefined)).not.toThrow();
  });

  test.each([
    remote,
    "postgres://user:secret@localhost.example.com/app",
    "postgres://user:secret@localhost/app?host=db.example.com",
    "postgres:///app",
  ])("refuses %s", (url) => {
    expect(() => assertLocalDatabase(url, undefined)).toThrow("not local");
  });

  test("does not leak the password in the error", () => {
    expect(() => assertLocalDatabase(remote, undefined)).toThrow(
      expect.not.stringContaining("secret"),
    );
  });

  test("allows a remote host only when it is named exactly", () => {
    expect(() => assertLocalDatabase(remote, "db.example.com")).not.toThrow();
    expect(() => assertLocalDatabase(remote, "example.com")).toThrow();
    expect(() => assertLocalDatabase(remote, "true")).toThrow();
  });
});
