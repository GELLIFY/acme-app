import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Runs the real script in a repo of its own, with a fake `docker`: the checks have none
const script = ".claude/agents/experiment.sh";
const real = "postgres://real:secret@db.example.com:5432/real";
const hostile = {
  DATABASE_URL: real,
  POSTGRES_BASE_URL: "postgres://real:secret@db.example.com:5432",
  DSQL_ENDPOINT: "real.dsql.example.com",
  DB_AUTH: "aws-iam",
  PGHOST: "db.example.com",
  AWS_PROFILE: "real",
  AWS_ACCESS_KEY_ID: "real",
  RESEND_API_KEY: "real",
  OTEL_EXPORTER_OTLP_ENDPOINT: "https://real.example.com",
  OTEL_EXPORTER_OTLP_HEADERS: "Authorization=real",
  ALLOW_DB_RESET_HOST: "db.example.com",
};

let folder: string;
let checkout: string;
let worktree: string;
beforeAll(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "experiment-")));
  checkout = join(folder, "checkout");
  worktree = join(folder, "my worktree");
  for (const file of [
    script,
    ".env.example",
    "tsconfig.json",
    "scripts/provision-db.ts",
    "scripts/lib/worktree.ts",
    "src/load-env.ts",
    "src/server/db/assert-local-database.ts",
  ]) {
    mkdirSync(dirname(join(checkout, file)), { recursive: true });
    cpSync(file, join(checkout, file));
  }
  const git = (...args: string[]) => {
    const identity = ["-c", "user.name=a", "-c", "user.email=a@example.com"];
    const run = Bun.spawnSync(["git", ...identity, ...args], { cwd: checkout });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  };
  git("init", "-q");
  git("add", ".");
  git("-c", "commit.gpgsign=false", "commit", "-qm", "a");
  git("worktree", "add", "-q", "--detach", worktree);
  symlinkSync(
    join(process.cwd(), "node_modules"),
    join(worktree, "node_modules"),
  );
  mkdirSync(join(folder, "bin"));
  writeFileSync(
    join(folder, "bin/docker"),
    `#!/bin/sh\necho "$@" >>"${folder}/asked"\n[ "$1" != port ] || echo "$FAKE_ADDRESS"\n`,
    { mode: 0o755 },
  );
});
afterAll(() => rmSync(folder, { recursive: true }));

function run(cwd: string, args: string[], address = "127.0.0.1:55555") {
  writeFileSync(join(cwd, ".env"), `DATABASE_URL=${real}\nKEY=real\n`);
  rmSync(join(cwd, ".env.local"), { force: true });
  const { exitCode, stdout, stderr } = Bun.spawnSync(
    [join(cwd, script), ...args],
    {
      cwd,
      env: {
        ...process.env,
        ...hostile,
        FAKE_ADDRESS: address,
        PATH: `${folder}/bin:${process.env.PATH}`,
      },
    },
  );
  return { exitCode, out: stdout.toString(), error: stderr.toString() };
}

// What a command sees after it has loaded the files, as the app does
const show = [
  "bun",
  "-e",
  'await import("./src/load-env.ts"); console.log(JSON.stringify(process.env))',
];

describe("experiment.sh", () => {
  it("hides the shell and the real .env from a command without a database", () => {
    const { exitCode, out } = run(worktree, show);
    expect(exitCode).toBe(0);
    expect(out).not.toContain("real");
    expect(out).not.toContain("example.com");
    expect(JSON.parse(out).DATABASE_URL).toBe(
      "postgres://none:none@127.0.0.1:1/none",
    );
    expect(readFileSync(join(worktree, ".env"), "utf8")).toBe(
      readFileSync(".env.example", "utf8"),
    );
  });

  it("sends a command with a database to the container of the worktree", () => {
    const { exitCode, out, error } = run(worktree, ["--db", ...show]);
    expect(error).toContain(
      "Database: 127.0.0.1:55555/main_my_worktree, in the container experiment-my-worktree",
    );
    expect(exitCode).toBe(0);
    expect(out).not.toContain("example.com");
    expect(JSON.parse(out).DATABASE_URL).toBe(
      "postgres://postgres:postgres@127.0.0.1:55555/main_my_worktree",
    );
    expect(readFileSync(join(folder, "asked"), "utf8")).toContain(
      "run --rm -d --name experiment-my-worktree -e POSTGRES_PASSWORD=postgres -p 127.0.0.1::5432 ",
    );
  });

  it("stops before the command when it would go anywhere else", () => {
    const open = run(worktree, ["--db", "echo", "ran"], "0.0.0.0:5432");
    expect(open.exitCode).toBe(1);
    expect(open.out).toBe("");
    expect(open.error).toContain("not only on this machine");

    const example = join(worktree, ".env.example");
    const before = readFileSync(example, "utf8");
    writeFileSync(example, `${before}\nDSQL_ENDPOINT=x.example.com\n`);
    const cloud = run(worktree, ["--db", "echo", "ran"]);
    writeFileSync(example, before);
    expect(cloud.exitCode).toBe(1);
    expect(cloud.out).toBe("");
    expect(cloud.error).toContain("would use a cloud database");
  });

  it("never touches the .env of someone's own checkout", () => {
    const { exitCode, out, error } = run(checkout, ["echo", "ran"]);
    expect(exitCode).toBe(1);
    expect(out).toBe("");
    expect(error).toContain("someone's own checkout");
    expect(readFileSync(join(checkout, ".env"), "utf8")).toContain("KEY=real");
  });

  it("removes only its own container", () => {
    expect(run(worktree, ["--stop"]).exitCode).toBe(0);
    expect(readFileSync(join(folder, "asked"), "utf8")).toEndWith(
      "rm -f experiment-my-worktree\n",
    );
  });
});
