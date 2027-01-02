import { describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import { DrizzleQueryError } from "drizzle-orm/errors";

import { describeError } from "./logger";

describe("describeError", () => {
  it("leaves out the values of a failed query", () => {
    // Random, because the stack holds paths, and a folder can have any name
    const name = `ada${randomBytes(8).toString("hex")}`;
    const cause = Object.assign(new Error("duplicate key"), {
      code: "23505",
      detail: `Key (email)=(${name}@example.com) already exists.`,
    });
    const error = new DrizzleQueryError(
      'insert into "user"',
      [`${name}\n${name}`, `${name}@example.com`],
      cause,
    );

    const described = describeError(error);

    expect(described.message).toBe('Failed query: insert into "user"');
    expect(described.cause).toMatchObject({ code: "23505" });
    expect(described.stack).toContain("logger.test.ts");
    expect(JSON.stringify(described)).not.toContain(name);
  });
});
