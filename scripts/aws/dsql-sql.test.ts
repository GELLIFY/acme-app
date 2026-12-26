import { describe, expect, it } from "bun:test";

import { finishForDsql } from "./dsql-sql";

const breakpoint = "\n--> statement-breakpoint\n";

describe("finishForDsql", () => {
  it("checks the existing rows after adding a foreign key", () => {
    const sql =
      'ALTER TABLE "todo" ADD CONSTRAINT "todo_user_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id") NOT VALID;';

    expect(finishForDsql(sql, { repeatable: false })).toBe(
      `${sql}${breakpoint}ALTER TABLE ASYNC "todo" VALIDATE CONSTRAINT "todo_user_fk";`,
    );
  });

  it("lets a preview run again what a stopped deploy already made", () => {
    const sql = [
      'CREATE TABLE "todo" ("id" uuid);',
      'CREATE INDEX ASYNC "todo_idx" ON "todo" ("id");',
      'CREATE UNIQUE INDEX ASYNC "todo_key" ON "todo" ("id");',
      'ALTER TABLE "todo" ADD COLUMN "done" boolean;',
    ].join(breakpoint);

    expect(finishForDsql(sql, { repeatable: true }).split(breakpoint)).toEqual([
      'CREATE TABLE IF NOT EXISTS "todo" ("id" uuid);',
      'CREATE INDEX ASYNC IF NOT EXISTS "todo_idx" ON "todo" ("id");',
      'CREATE UNIQUE INDEX ASYNC IF NOT EXISTS "todo_key" ON "todo" ("id");',
      'ALTER TABLE "todo" ADD COLUMN IF NOT EXISTS "done" boolean;',
    ]);
    expect(finishForDsql(sql, { repeatable: false })).toBe(sql);
  });
});
