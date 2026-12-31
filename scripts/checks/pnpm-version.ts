// Runs before each install in CI and in `pnpm check`: fails when an older pnpm would do it.
// package.json picks the version of pnpm (`packageManager`, `devEngines`), and an older one still
// obeys overrides and patches written there, and accepts a lockfile that swaps a package for a
// local folder. So this asks the pnpm that runs, and the minimum is here, not in package.json.
const minimumMajor = 12;

const { exitCode, stdout } = Bun.spawnSync(["pnpm", "--version"], {
  env: process.env,
});
const version = stdout.toString().trim();
const major = /^(\d+)\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.exec(version)?.[1];

if (exitCode !== 0 || Number(major ?? 0) < minimumMajor) {
  console.error(
    `The checks need pnpm ${minimumMajor} or later, but this is ${version ? `"${version}"` : "unknown"}.
Look at packageManager and devEngines in package.json. The minimum is in scripts/checks/pnpm-version.ts`,
  );
  process.exit(1);
}
