import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  lstatSync,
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
// In every real value. Random, because the output also holds paths, and a folder can have any name
const mark = `real-${randomBytes(8).toString("hex")}`;
const host = `${mark}.example.com`;
const real = `postgres://${mark}:secret@${host}:5432/${mark}`;
const hostile = {
  DATABASE_URL: real,
  POSTGRES_BASE_URL: `postgres://${mark}:secret@${host}:5432`,
  DSQL_ENDPOINT: `${mark}.dsql.example.com`,
  DB_AUTH: "aws-iam",
  PGHOST: host,
  AWS_PROFILE: mark,
  AWS_CONFIG_FILE: `/${mark}`,
  AWS_ACCESS_KEY_ID: mark,
  RESEND_API_KEY: mark,
  OTEL_EXPORTER_OTLP_ENDPOINT: `https://${host}`,
  OTEL_EXPORTER_OTLP_HEADERS: `Authorization=${mark}`,
  ALLOW_DB_RESET_HOST: host,
};

const secret = `DATABASE_URL=${real}\nKEY=${mark}\n`;
const nowhere = "postgres://none:none@127.0.0.1:1/none";

let folder: string;
let checkout: string;
let worktree: string;

function git(cwd: string, ...args: string[]) {
  const settings = ["user.name=a", "user.email=a@example.com"];
  const run = Bun.spawnSync(
    ["git", ...settings.flatMap((s) => ["-c", s]), ...args],
    { cwd },
  );
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  return run.stdout.toString().trim();
}

/** A file of the worktree. */
const at = (name: string) => join(worktree, name);
const read = (name: string) => readFileSync(at(name), "utf8");

beforeAll(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "experiment-")));
  checkout = join(folder, "checkout");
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
  git(checkout, "init", "-q");
  git(checkout, "add", ".");
  git(checkout, "-c", "commit.gpgsign=false", "commit", "-qm", "a");
  mkdirSync(join(folder, "bin"));
  // It has one container at most: the file `owner` holds its label
  writeFileSync(
    join(folder, "bin/docker"),
    `#!/bin/sh
echo "$@" >>"${folder}/asked"
[ "$1" != -H ] || shift 2
case "$1" in
  context) echo "$FAKE_SOCKET" ;;
  ps) [ ! -e "${folder}/owner" ] || cat "${folder}/owner" ;;
  run) for a; do case "$a" in experiment=*) echo "of \${a#experiment=}" >"${folder}/owner" ;; esac; done ;;
  port) echo "$FAKE_ADDRESS" ;;
  rm) rm "${folder}/owner" ;;
esac
`,
    { mode: 0o755 },
  );
});
afterAll(() => rmSync(folder, { recursive: true }));

// A new worktree for each test, as an agent gets one
let count = 0;
beforeEach(() => {
  count += 1;
  worktree = join(checkout, `.claude/worktrees/my agent ${count}`);
  git(checkout, "worktree", "add", "-q", "--detach", worktree);
  symlinkSync(join(process.cwd(), "node_modules"), at("node_modules"));
  for (const file of ["asked", "owner"]) {
    rmSync(join(folder, file), { force: true });
  }
  writeFileSync(at(".env"), secret);
});

const asked = () => readFileSync(join(folder, "asked"), "utf8");

function run(args: string[], env: Record<string, string> = {}, cwd = worktree) {
  const { exitCode, stdout, stderr } = Bun.spawnSync(
    ["bash", script, ...args],
    {
      cwd,
      env: {
        ...process.env,
        ...hostile,
        FAKE_ADDRESS: "127.0.0.1:55555",
        FAKE_SOCKET: "unix:///var/run/docker.sock",
        PATH: `${folder}/bin:${process.env.PATH}`,
        ...env,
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
// What one sees that loads only .env, by itself
const node = ["node", "--env-file=.env", "-p", "process.env.DATABASE_URL"];

describe("experiment.sh", () => {
  it("hides the shell and the real files from a command without a database", () => {
    writeFileSync(at(".env.local"), `DSQL_ENDPOINT=${mark}\nPGHOST=${mark}\n`);
    const { exitCode, out } = run(show);
    expect(exitCode).toBe(0);
    expect(out).not.toContain(mark);
    expect(JSON.parse(out)).toMatchObject({
      DATABASE_URL: nowhere,
      AWS_CONFIG_FILE: "/dev/null",
      AWS_SHARED_CREDENTIALS_FILE: "/dev/null",
      AWS_EC2_METADATA_DISABLED: "true",
    });
    expect(run(node).out).toBe(`${nowhere}\n`);
  });

  it("sends a command with a database to the container of the worktree", () => {
    const { exitCode, out, error } = run(["--db", ...show]);
    const name = `my_agent_${count}`;
    const url = `postgres://postgres:postgres@127.0.0.1:55555/main_${name}`;
    expect(error).toContain(
      `Database: 127.0.0.1:55555/main_${name}, in the container experiment-my-agent-${count}`,
    );
    expect(exitCode).toBe(0);
    expect(out).not.toContain(mark);
    expect(JSON.parse(out).DATABASE_URL).toBe(url);
    expect(asked()).toContain(
      `--label experiment=${worktree} -e POSTGRES_PASSWORD=postgres -p 127.0.0.1::5432 `,
    );
    // It uses the one that runs already, also for a command that reads only .env
    expect(run(["--db", ...node]).out).toBe(`${url}\n`);
    expect(asked().match(/ run /g)).toHaveLength(1);
    // And one that lets .env win reaches no database at all
    expect(read(".env")).toEndWith(`\nDATABASE_URL=${nowhere}\n`);
    expect(read(".env").match(/DATABASE_URL=/g)).toHaveLength(1);
  });

  it("moves real files aside once, and never over another one", () => {
    writeFileSync(at(".env.local"), "KEY=local\n");
    writeFileSync(at(".env.kept.local"), "KEY=older\n");
    const { error } = run(["true"]);
    expect(error).toContain("Moved .env to .env.kept-2.local");
    expect(error).toContain("Moved .env.local to .env.kept-3.local");
    expect(read(".env.kept.local")).toBe("KEY=older\n");
    expect(read(".env.kept-2.local")).toBe(secret);
    expect(read(".env.kept-3.local")).toBe("KEY=local\n");

    // What an experiment leaves there is its own
    expect(run(["--db", "true"]).error).not.toContain("Moved");
    expect(run(["true"]).error).not.toContain("Moved");
    // Until someone adds something
    writeFileSync(at(".env.local"), `${read(".env.local")}KEY=added\n`);
    expect(run(["true"]).error).toContain("Moved .env.local");
    expect(read(".env.kept-4.local")).toContain("KEY=added");

    for (const name of [".env.kept.local", ".env.kept-2.local"]) {
      git(process.cwd(), "check-ignore", "-q", name);
    }
  });

  it("doesn't write through a link", () => {
    run(["true"]);
    const elsewhere = join(folder, "elsewhere");
    for (const name of [".env", ".env.local"]) {
      // Also when it points to what the script itself would write
      for (const text of [secret, read(name)]) {
        writeFileSync(elsewhere, text);
        rmSync(at(name));
        symlinkSync(elsewhere, at(name));
        expect(run(["true"]).exitCode).toBe(0);
        expect(readFileSync(elsewhere, "utf8")).toBe(text);
        expect(lstatSync(at(name)).isSymbolicLink()).toBe(false);
      }
    }
  });

  it("leaves .env alone without an .env.example", () => {
    rmSync(at(".env.example"));
    const { exitCode, error } = run(["echo", "ran"]);
    expect(exitCode).toBe(1);
    expect(error).toContain("no .env.example");
    expect(read(".env")).toBe(secret);
  });

  it("stops before the command when it would go anywhere else", () => {
    const open = run(["--db", "echo", "ran"], { FAKE_ADDRESS: "0.0.0.0:5432" });
    expect(open).toMatchObject({ exitCode: 1, out: "" });
    expect(open.error).toContain("not only on this machine");

    writeFileSync(
      at("scripts/provision-db.ts"),
      'await Bun.write(".env.local", "DATABASE_URL=postgres://a@127.0.0.1:5432/main");',
    );
    const other = run(["--db", "echo", "ran"]);
    expect(other).toMatchObject({ exitCode: 1, out: "" });
    expect(other.error).toContain("would use 127.0.0.1:5432/main, not");
  });

  it("uses only the Docker of this machine", () => {
    for (const args of [["--stop"], ["--db", "echo", "ran"]]) {
      const remote = run(args, {
        FAKE_SOCKET: "tcp://docker.example.com:2376",
      });
      expect(remote).toMatchObject({ exitCode: 1, out: "" });
      expect(remote.error).toContain("not on this machine");
    }
    expect(asked()).not.toMatch(/ (run|rm) /);
  });

  it("neither uses nor removes a container that isn't its own", () => {
    for (const label of ["of ", "of /another/worktree"]) {
      writeFileSync(join(folder, "owner"), `${label}\n`);
      for (const args of [["--stop"], ["--db", "echo", "ran"]]) {
        const { exitCode, out, error } = run(args);
        expect({ exitCode, out }).toEqual({ exitCode: 1, out: "" });
        expect(error).toContain("is not of this worktree");
      }
    }
    expect(asked()).not.toMatch(/ (run|rm|exec) /);
  });

  it("removes its container with the data", () => {
    expect(run(["--stop"]).exitCode).toBe(0);
    expect(asked()).not.toContain(" rm ");
    run(["--db", "true"]);
    expect(run(["--stop"]).exitCode).toBe(0);
    expect(asked()).toEndWith(` rm -f -v experiment-my-agent-${count}\n`);
    expect(existsSync(join(folder, "owner"))).toBe(false);
  });

  // Each one is a place where a person can have a real .env
  describe("never touches the .env of", () => {
    function refuses(place: string, env = {}, cwd = place) {
      writeFileSync(join(place, ".env"), secret);
      const { exitCode, out, error } = run(["echo", "ran"], env, cwd);
      expect({ exitCode, out }).toEqual({ exitCode: 1, out: "" });
      expect(error).toContain("not a worktree made for an agent");
      expect(readFileSync(join(place, ".env"), "utf8")).toBe(secret);
      expect(existsSync(join(place, ".env.kept.local"))).toBe(false);
    }

    it("the main checkout", () => refuses(checkout));

    it("a worktree made by hand", () => {
      const place = join(folder, "worktrees/by hand");
      git(checkout, "worktree", "add", "-q", "--detach", place);
      refuses(place);
    });

    it("a clone in a folder called worktrees", () => {
      const place = join(folder, ".claude/worktrees/clone");
      git(folder, "clone", "-q", checkout, place);
      refuses(place);
    });

    it("a clone next to the worktrees, also when GIT_DIR names the repo", () => {
      const place = join(checkout, ".claude/worktrees/clone");
      git(folder, "clone", "-q", checkout, place);
      refuses(place);
      refuses(place, { GIT_DIR: join(checkout, ".git") });
    });

    it("a working copy of a bare repo", () => {
      const bare = join(folder, "worktrees/bare.git");
      const place = join(folder, "worktrees/copy");
      git(folder, "clone", "-q", "--bare", checkout, bare);
      git(bare, "worktree", "add", "-q", "--detach", place);
      refuses(place);
    });

    it("the main checkout, when GIT_DIR names a worktree", () => {
      const GIT_DIR = git(worktree, "rev-parse", "--absolute-git-dir");
      refuses(checkout, { GIT_DIR });
      refuses(checkout, { GIT_DIR, GIT_WORK_TREE: worktree });
    });

    it("another tree that CDPATH names", () => {
      writeFileSync(join(checkout, ".env"), secret);
      const { exitCode } = run(["true"], { CDPATH: checkout });
      expect(exitCode).toBe(0);
      expect(readFileSync(join(checkout, ".env"), "utf8")).toBe(secret);
      expect(read(".env")).not.toBe(secret);
      // And the other way round
      refuses(checkout, { CDPATH: worktree });
      expect(read(".env")).not.toBe(secret);
    });
  });
});
