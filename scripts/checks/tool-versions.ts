// Part of `pnpm check`, before the install: fails when package.json gets a tool the checks run from
// anywhere but its published version. `"oxlint": "link:tools/lint"` installs fine and could then
// pass any code. Takes another package.json as its argument, for the tests.
import { readFileSync } from "node:fs";

const tools = [
  // What scripts/check.sh runs, and what Oxlint loads
  "oxlint",
  "oxlint-tsgolint",
  "@shadcn/lint",
  "oxfmt",
  "typescript",
  "vite",
  // What vite.config.ts loads: it runs inside the build
  "@babel/core",
  "@rolldown/plugin-babel",
  "@tailwindcss/vite",
  "@tanstack/router-plugin",
  "@vitejs/plugin-react",
  "babel-plugin-react-compiler",
];
const exactVersion = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

const file = process.argv[2] ?? "package.json";
const manifest = JSON.parse(readFileSync(file, "utf8")) as Record<
  string,
  Record<string, string> | undefined
>;
// All of them, because a package can be in two and only one is installed
const sections = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

const problems = tools.flatMap((tool) => {
  const versions = sections.flatMap((name) => manifest[name]?.[tool] ?? []);
  if (versions.length === 0) return `  ${tool} is missing`;
  return versions
    .filter((version) => !exactVersion.test(version))
    .map((version) => `  ${tool} is "${version}"`);
});

if (problems.length > 0) {
  console.error(
    `The checks run these packages, so ${file} must give each a plain version number, like "1.2.3":
${problems.join("\n")}
If the project no longer uses one, take it off the list in scripts/checks/tool-versions.ts`,
  );
  process.exit(1);
}
