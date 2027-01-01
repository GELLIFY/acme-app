// Part of `pnpm check`: fails when `pnpm land` would run anything but scripts/land.sh. That script
// counts as a check, but package.json counts as product, so without this a change to the product
// could land the next ones in another way. To change the command, first allow the new one here.
// Takes another package.json as its argument, for the tests.
import { readFileSync } from "node:fs";

// The system's bash by its full path, because any package can put a `bash` in node_modules/.bin
const command = "/bin/bash scripts/land.sh";

const file = process.argv[2] ?? "package.json";
const { scripts = {} } = JSON.parse(readFileSync(file, "utf8")) as {
  scripts?: Record<string, string>;
};

const problems = [
  ...(scripts.land === command
    ? []
    : [
        `  land is ${scripts.land === undefined ? "missing" : JSON.stringify(scripts.land)}, not "${command}"`,
      ]),
  // pnpm runs these two before and after `land`
  ...["preland", "postland"]
    .filter((name) => name in scripts)
    .map((name) => `  ${name} has to go, because pnpm runs it with land`),
];

if (problems.length > 0) {
  console.error(
    `\`pnpm land\` has to run only scripts/land.sh, because that script decides whether a change can go into main. In the scripts of ${file}:
${problems.join("\n")}`,
  );
  process.exit(1);
}
