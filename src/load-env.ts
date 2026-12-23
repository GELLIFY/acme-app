import { config } from "dotenv";

// Give CLI tooling (drizzle-kit, bun seed) the env precedence of `next dev`:
// the shell wins, then .env.local (per branch), then .env (shared secrets).
//
// drizzle-kit has already copied .env into process.env by the time this runs,
// so a value equal to the one in .env counts as coming from that file. Without
// this, its commands would use the shared database instead of the branch's own.
const read = (path: string) =>
  config({ path, processEnv: {}, quiet: true }).parsed ?? {};

const shared = read(".env");

for (const [key, value] of Object.entries({
  ...shared,
  ...read(".env.local"),
})) {
  const current = process.env[key];
  if (current === undefined || current === shared[key]) {
    process.env[key] = value;
  }
}
