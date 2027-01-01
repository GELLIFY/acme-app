// Part of `pnpm check`, before the install: fails when package.json gets a package from anywhere
// but its published version. `"oxlint": "link:tools/lint"` installs fine and could then pass any
// code. It covers every package, because the tests and the build load most of them. It only reads
// package.json: pnpm-version.ts keeps out the pnpm versions that take a swap from other places.
// Takes another package.json as its argument, for the tests.
import { readFileSync } from "node:fs";

// What scripts/check.sh runs, and what Oxlint loads
const tools = [
  "oxlint",
  "oxlint-tsgolint",
  "@shadcn/lint",
  "oxfmt",
  "typescript",
  "vite",
];
const exactVersion = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const isVersion = (name: string, version: string) =>
  // `pnpm add` writes ^1.2.3, which still comes from the registry
  exactVersion.test(
    tools.includes(name) ? version : version.replace(/^[~^]/, ""),
  );

const file = process.argv[2] ?? "package.json";
const manifest = JSON.parse(readFileSync(file, "utf8")) as Record<
  string,
  Record<string, string> | undefined
>;
// Not merged, because a package can be in two and only one is installed
const packages = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
].flatMap((section) => Object.entries(manifest[section] ?? {}));

const problems = [
  ...tools
    .filter((tool) => !packages.some(([name]) => name === tool))
    .map((tool) => `  ${tool} is missing, and the checks run it`),
  ...packages
    .filter(([name, version]) => !isVersion(name, version))
    .map(([name, version]) => `  ${name} is "${version}"`),
];

if (problems.length > 0) {
  console.error(
    `Every package in ${file} needs a version number, like "1.2.3", not a folder, an alias or an address, because the checks load them:
${problems.join("\n")}`,
  );
  process.exit(1);
}
