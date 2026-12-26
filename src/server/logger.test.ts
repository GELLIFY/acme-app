import { describe, expect, it } from "bun:test";
import { DrizzleQueryError } from "drizzle-orm/errors";

import { describeError } from "./logger";

describe("describeError", () => {
  it("leaves out the values of a failed query", () => {
    const cause = Object.assign(new Error("duplicate key"), {
      code: "23505",
      detail: "Key (email)=(ada@example.com) already exists.",
    });
    const error = new DrizzleQueryError(
      'insert into "user"',
      ["Ada\nLovelace", "ada@example.com"],
      cause,
    );

    const described = describeError(error);

    expect(described.message).toBe('Failed query: insert into "user"');
    expect(described.cause).toMatchObject({ code: "23505" });
    expect(described.stack).toContain("logger.test.ts");
    expect(JSON.stringify(described)).not.toMatch(/ada/i);
  });
});
