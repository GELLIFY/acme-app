// Part of `pnpm check`, after the tests: reads what `bun test` printed and fails unless it ends with
// a summary where tests ran and none failed. The exit code isn't enough: code that a test imports
// can stop the run before a failure is reported. src/tests/happydom.ts makes `process.exit` fail the
// run too, because code that prints a summary of its own before it exits would pass here.
import { readFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";

const file = process.argv[2];
if (!file) throw new Error("Usage: test-summary.ts <output of bun test>");
const output = stripVTControlCharacters(readFileSync(file, "utf8"));

// Bun prints the summary last, after an empty line
const summary =
  output
    .trimEnd()
    .split(/\r?\n\s*\n/)
    .at(-1) ?? "";
const count = (name: string) =>
  Number(new RegExp(`^ *(\\d+) ${name}$`, "m").exec(summary)?.[1] ?? NaN);

const finished = /^Ran \d+ tests? across \d+ files?\..*$/.test(
  summary.split(/\r?\n/).at(-1) ?? "",
);
if (!finished || !(count("pass") > 0) || count("fail") !== 0) {
  console.error(
    `The test run has no final summary with passed tests and "0 fail", so it doesn't count as passed.
If no test failed above, something ended the run early: look for process.exit in code the tests import.`,
  );
  process.exit(1);
}
