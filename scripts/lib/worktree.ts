import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { basename } from "node:path";

const MAIN_BRANCHES = new Set(["main", "master"]);

/** Base Postgres connection (without a database) for the shared local instance. */
const POSTGRES_BASE_URL =
  process.env.POSTGRES_BASE_URL ?? "postgres://postgres:postgres@localhost:5432";

/** Branch for naming purposes; detached HEAD falls back to the worktree dir name. */
export function resolveBranch(gitBranch: string, worktreeDir: string): string {
  if (gitBranch !== "HEAD") return gitBranch;
  return basename(worktreeDir);
}

export function currentBranch(): string {
  const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const toplevel = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
  return resolveBranch(branch, toplevel);
}

function slug(branch: string, separator: string): string {
  return branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, separator)
    .replace(
      new RegExp(`^\\${separator}+|\\${separator}+$`, "g"),
      "",
    );
}

/** Database name inside the shared Postgres for this worktree. */
export function databaseName(branch: string): string {
  if (MAIN_BRANCHES.has(branch)) return "main";
  return `main_${slug(branch, "_")}`.slice(0, 63);
}

/**
 * Host the dev server is opened at. Browsers send every *.localhost name to this
 * machine. Cookies ignore the port, so without its own name each worktree would
 * sign the others out.
 */
export function hostName(branch: string): string {
  if (MAIN_BRANCHES.has(branch)) return "localhost";
  // A DNS label holds at most 63 characters
  const label = `acme-${slug(branch, "-")}`.slice(0, 63).replace(/-+$/, "");
  return `${label}.localhost`;
}

export function databaseUrl(branch: string): string {
  return `${POSTGRES_BASE_URL}/${databaseName(branch)}`;
}

export function adminDatabaseUrl(): string {
  return `${POSTGRES_BASE_URL}/postgres`;
}

/** Port to try first, so a branch usually keeps the same URL. */
export function preferredPort(branch: string): number {
  if (MAIN_BRANCHES.has(branch)) return 3000;
  let hash = 0;
  for (const char of branch) hash = (hash * 31 + char.charCodeAt(0)) % 1000;
  return 3001 + hash;
}

function isPortTaken(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, host);
    const done = (taken: boolean) => {
      socket.destroy();
      resolve(taken);
    };
    socket.once("connect", () => done(true));
    // Refused, or this machine has no IPv6
    socket.once("error", () => done(false));
  });
}

/**
 * First port from `port` up that nothing answers on. It connects instead of trying
 * to listen, because bun can't listen on every address without IPv6 (cloud sessions).
 */
export async function findFreePort(port: number): Promise<number> {
  const taken = await Promise.all([
    isPortTaken("127.0.0.1", port),
    isPortTaken("::1", port),
  ]);
  return taken.includes(true) ? findFreePort(port + 1) : port;
}

/** Merge keys into .env.local, preserving any other lines already there. */
export function upsertEnvLocal(values: Record<string, string>): void {
  const path = ".env.local";
  const lines = existsSync(path)
    ? readFileSync(path, "utf8").split("\n").filter(Boolean)
    : [];
  const map = new Map<string, string>();
  for (const line of lines) {
    const eq = line.indexOf("=");
    if (eq > 0) map.set(line.slice(0, eq), line.slice(eq + 1));
  }
  for (const [key, value] of Object.entries(values)) map.set(key, value);
  const body = [...map].map(([k, v]) => `${k}=${v}`).join("\n");
  writeFileSync(path, `${body}\n`);
}
