// Part of `pnpm check`: fails on migrations that break the version of the app still running.
// Takes another folder as its argument, for the tests.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { findDestructive } from "./destructive-sql";

const folder = process.argv[2] ?? "src/server/db/migrations";

let failed = false;
for (const name of readdirSync(folder, { recursive: true }).map(String)) {
  if (!name.endsWith(".sql")) continue;
  const file = join(folder, name);
  for (const found of findDestructive(readFileSync(file, "utf8"))) {
    failed = true;
    console.error(
      `${file}:${found.line} ${found.reason}:\n  ${found.statement}\n`,
    );
  }
}

if (failed) {
  console.error(
    `Production runs migrations before the new version, while the old one still serves people.
Add first, and drop in a later release. If no running release needs it any more, put this on the
line above the statement: -- allow-destructive: <reason>
See docs/agents/database.md`,
  );
  process.exit(1);
}
