import { spawn } from "node:child_process";

import {
  currentBranch,
  findFreePort,
  hostName,
  preferredPort,
  upsertEnvLocal,
} from "./lib/worktree";

const branch = currentBranch();
const port = await findFreePort(preferredPort(branch));
const url = `http://${hostName(branch)}:${port}`;

upsertEnvLocal({ BETTER_AUTH_URL: url });
console.log(`[dev] ${url}`);

const child = spawn("next", ["dev"], {
  stdio: "inherit",
  // bun has already loaded .env into process.env, and that wins over .env.local
  // in `next dev`. So the URL has to be set here too, or the first run on a
  // branch rejects every sign-in with "Invalid origin".
  env: { ...process.env, PORT: String(port), BETTER_AUTH_URL: url },
});
child.on("exit", (code: number | null) => process.exit(code ?? 0));
