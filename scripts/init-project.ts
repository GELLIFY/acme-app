/**
 * Turns a copy of the template into a named project, then removes itself.
 * Usage: pnpm init:project "My Product" @GELLIFY/my-team "What it does."
 */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

import { ownerWarning, parseArgs, rename } from "./lib/init-project";

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function fail(message: string): never {
  console.error(`[init] ${message}`);
  process.exit(1);
}

const project = parseArgs(process.argv.slice(2));
if (typeof project === "string") fail(project);

if (
  /GELLIFY\/acme-app(\.git)?$/i.test(git("remote", "-v").split(/\s+/)[1] ?? "")
) {
  fail("This is the template itself. Run it in a repo created from it.");
}
if (git("status", "--porcelain")) {
  fail("Commit your changes first, so you can review and undo this one.");
}

function oxfmt(...args: string[]): boolean {
  try {
    execFileSync("pnpm", ["exec", "oxfmt", ...args], { stdio: "inherit" });
    return true;
  } catch {
    return false;
  }
}
if (!oxfmt("--version")) fail("Run `pnpm install` first.");

// Applied migrations must not change, and the guide describes the template
const files = git(
  "ls-files",
  "-z",
  "--",
  "*.ts",
  "*.tsx",
  "*.md",
  "*.json",
  "*.html",
  ".github/CODEOWNERS",
  ":!.agents",
  ":!src/server/db/migrations",
  ":!docs/new-project.md",
  ":!scripts/init-project.ts",
  ":!scripts/lib/init-project*",
  ":!scripts/new-project*",
  ":!scripts/lib/new-project*",
).split("\0");

for (const file of files.filter(Boolean)) {
  const before = readFileSync(file, "utf8");
  const after = rename(file, before, project);
  if (after !== before) writeFileSync(file, after);
}

// A longer or shorter name can change where lines wrap
if (!oxfmt()) {
  fail("Formatting failed. Undo with `git restore .`, then try again.");
}

// Last, so a failure above leaves the script in place. `new:project` starts other projects from the
// template, needs these files, and runs this script itself
for (const file of [
  "scripts/new-project.ts",
  "scripts/new-project.test.ts",
  "scripts/lib/new-project.ts",
  "scripts/lib/new-project.test.ts",
  "scripts/init-project.ts",
  "scripts/lib/init-project.ts",
  "scripts/lib/init-project.test.ts",
]) {
  rmSync(file);
}

console.log(`[init] Renamed to ${project.name} (${project.slug}).`);
console.log("[init] Review with `git diff`, then follow docs/new-project.md.");

const warning = ownerWarning(project.owner, (args) =>
  execFileSync("gh", args, { encoding: "utf8", stdio: "pipe" }),
);
if (warning) console.warn(`[init] Warning: ${warning}`);
