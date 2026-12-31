import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findDestructive } from "./destructive-sql";

const folder = mkdtempSync(join(tmpdir(), "migrations-"));
afterAll(() => rmSync(folder, { recursive: true }));

/** Runs the check the way scripts/check.sh does. */
function check(...args: string[]) {
  const { exitCode, stderr } = Bun.spawnSync([
    process.execPath,
    "scripts/checks/migrations.ts",
    ...args,
  ]);
  return { exitCode, message: stderr.toString() };
}

describe("migration check", () => {
  it("passes the app's own migrations", () => {
    expect(check()).toEqual({ exitCode: 0, message: "" });
  });

  it.each([
    'ALTER TABLE "todo" DROP COLUMN "text";',
    'ALTER TABLE "todo" RENAME COLUMN "text" TO "title";',
    'ALTER TABLE "todo" ALTER COLUMN "text" SET DATA TYPE integer;',
  ])("fails, and says where and how to allow it: %s", (statement) => {
    const file = join(folder, "0001_change.sql");
    writeFileSync(file, `SELECT 1;--> statement-breakpoint\n${statement}`);

    const { exitCode, message } = check(folder);

    expect(exitCode).toBe(1);
    expect(message).toContain(`${file}:2`);
    expect(message).toContain(statement.slice(0, -1));
    expect(message).toContain("-- allow-destructive: <reason>");
  });
});

describe("findDestructive", () => {
  it.each([
    'DROP TABLE "todo" CASCADE;',
    "drop table if exists todo",
    'DROP TYPE "public"."status";',
    'ALTER TABLE "todo" DROP "text";',
    'ALTER TABLE "todo" ADD COLUMN "a" text, DROP COLUMN "text";',
    'ALTER TABLE "todo" DROP CONSTRAINT "todo_key", DROP COLUMN "text";',
    'ALTER TABLE "todo" RENAME TO "task";',
    'ALTER TABLE "todo" RENAME "text" TO "title";',
    'ALTER TABLE "todo" SET SCHEMA "old";',
    "ALTER TABLE todo\n  ALTER text\n  TYPE integer USING text::integer;",
    'ALTER TABLE "todo" /* why */ DROP COLUMN "text";',
    'DO $$ BEGIN ALTER TABLE "todo" DROP COLUMN "text"; END $$;',
    `INSERT INTO "todo" VALUES (E'it\\'s'); DROP TABLE "todo"; SELECT 'a';`,
    "COMMENT ON TABLE a IS $$it's$$; DROP TABLE b; SELECT 'x';",
    "-- allow-destructive: a\nDROP TABLE a\n--> statement-breakpoint\nDROP TABLE b",
    "ALTER TABLE a ALTER COLUMN type TYPE integer;",
    'SELECT 1;--> statement-breakpoint DROP TABLE "todo";',
    'SELECT 1; -- a note --> statement-breakpoint DROP TABLE "todo";',
    "-- a note\rDROP TABLE a;",
    "ALTER TABLE a ALTER COLUMN città TYPE integer;",
    "ALTER TABLE a ALTER COLUMN b$1 SET DATA TYPE integer;",
    'ALTER TABLE a ALTER COLUMN U&"b" TYPE integer;',
    'ALTER TABLE a ALTER COLUMN"b"TYPE integer;',
    "ALTER TABLE a DROP default$1;",
    'TRUNCATE "todo";',
    "TRUNCATE TABLE todo CASCADE;",
  ])("finds one in %s", (sql) => {
    expect(findDestructive(sql)).toHaveLength(1);
  });

  it.each([
    'CREATE TABLE "todo" ("type" text, "id" uuid);',
    'ALTER TABLE "todo" ADD COLUMN "type" text;',
    'ALTER TABLE "todo" ADD CONSTRAINT "fk" FOREIGN KEY ("a") REFERENCES "b"("id") ON DELETE cascade;',
    'ALTER TABLE "todo" ALTER COLUMN "text" DROP NOT NULL;',
    'ALTER TABLE "todo" ALTER COLUMN "text" DROP DEFAULT;',
    'ALTER TABLE "todo" DROP CONSTRAINT "todo_key";',
    'ALTER TABLE "todo" RENAME CONSTRAINT "a" TO "b";',
    'ALTER INDEX "a" RENAME TO "b";',
    'ALTER TABLE "todo"\n  DROP  CONSTRAINT "todo_key";',
    'ALTER  INDEX "a" RENAME TO "b";',
    "ALTER TABLE a ALTER COLUMN type SET NOT NULL;",
    "ALTER TABLE a ALTER COLUMN mytype SET NOT NULL;",
    "ALTER TABLE a ALTER COLUMN b DROP DEFAULT, ADD COLUMN c text;",
    'ALTER TABLE a ADD COLUMN b text\n--> statement-breakpoint\nDROP INDEX "i"',
    "DO $$ BEGIN\n-- allow-destructive: unused\nDROP TABLE a; END $$;",
    'DROP INDEX "todo_idx";',
    `ALTER TYPE "status" ADD VALUE 'done';`,
    '-- DROP TABLE "todo";',
    `INSERT INTO "todo" ("text") VALUES ('it''s; DROP TABLE todo;');`,
    'CREATE INDEX "DROP TABLE x" ON "todo" ("id");',
  ])("allows %s", (sql) => {
    expect(findDestructive(sql)).toEqual([]);
  });

  it("allows one statement with a reason on the line above it", () => {
    const sql = [
      "-- allow-destructive: nothing reads it since the last release",
      'ALTER TABLE "todo" DROP COLUMN "text";--> statement-breakpoint',
      'ALTER TABLE "todo" DROP COLUMN "done";',
    ].join("\n");
    expect(findDestructive(sql)).toMatchObject([
      { line: 3, statement: 'ALTER TABLE "todo" DROP COLUMN "done"' },
    ]);
  });

  it.each([
    "-- allow-destructive:\nDROP TABLE a;",
    "SELECT 1; -- allow-destructive: this is about the line before\nDROP TABLE a;",
    "SELECT 1;--> statement-breakpoint -- allow-destructive: so is this\nDROP TABLE a;",
    "SELECT '\n-- allow-destructive: only a text\n';DROP TABLE a;",
  ])("doesn't accept %j", (sql) => {
    expect(findDestructive(sql)).toHaveLength(1);
  });
});
