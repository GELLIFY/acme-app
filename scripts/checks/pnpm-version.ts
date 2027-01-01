// Runs before each install in CI and in `pnpm check`: fails when an older pnpm would do it.
// package.json picks the version of pnpm (`packageManager`, `devEngines`), and an older one still
// obeys overrides and patches written there, and accepts a lockfile that swaps a package for a
// local folder. So this asks the pnpm that runs, and the minimum is here, not in package.json.
// Run it with `--no-env-file`, or a committed .env file could change what pnpm answers here only.

// A full version, because the first releases of pnpm 12 still accept such a lockfile. Only raise it
const minimum = "12.30.1";

const { exitCode, stdout } = Bun.spawnSync(["pnpm", "--version"], {
  env: process.env,
});
const version = stdout.toString().trim();
const isVersion = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version);

if (exitCode !== 0 || !isVersion || Bun.semver.order(version, minimum) < 0) {
  console.error(
    `The checks need pnpm ${minimum} or later, but this is ${version ? `"${version}"` : "unknown"}.
Look at packageManager and devEngines in package.json. The minimum is in scripts/checks/pnpm-version.ts`,
  );
  process.exit(1);
}
