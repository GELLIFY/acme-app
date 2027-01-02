import {
  afterAll,
  beforeAll,
  beforeEach,
  expect,
  it,
  setDefaultTimeout,
} from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Runs the real command. Git is real too, and pushes to a folder that stands for GitHub. `gh`, `pnpm`,
// `docker` and `claude` are stand-ins that ask this test what to answer, and so does AWS, by its address.
setDefaultTimeout(30_000);

const repo = "org/shop";
const args = [repo, "My Shop", "@org/team", "Sells things."];
const command = join(import.meta.dir, "new-project.ts");

type Call = {
  program: string;
  args: string[];
  cwd: string;
  input: string;
  tags: string;
};
type Answer = string | { code: number; error: string };
type Reply = { status: number; type: string; text: string };

const top = realpathSync(mkdtempSync(join(tmpdir(), "new-project-")));
let folder = "";
let github = "";
let calls: Call[] = [];

/** What is out there before a run. Each test changes its own. */
const fresh = () => ({
  /** The repository on GitHub, and the name in its package.json. */
  exists: false,
  isPublic: false,
  from: "org/start",
  off: [] as string[],
  labels: [] as string[],
  rulesets: undefined as undefined | "refused" | "no queue" | "all",
  connected: false,
  checksPass: true,
  ci: "success",
  /** The command of pnpm that fails, from its first words. */
  failing: "",
  /** What happens on GitHub while the checks run. */
  meanwhile: () => {},
  stage: undefined as string | undefined,
  stageStatus: "CREATE_COMPLETE",
  registry: undefined as undefined | { tag?: string; stack: boolean },
  hasImage: false,
  hasEmailKey: false,
  releases: "[]",
  canWrite: "true",
  onPush: (_cwd: string) => {},
  answerToPlan: "yes",
});
let world = fresh();

const git = (cwd: string, ...words: string[]) => {
  const { status, stdout, stderr } = spawnSync("git", words, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...gitSettings },
  });
  if (status !== 0) throw new Error(`git ${words.join(" ")}: ${stderr}`);
  return stdout.trim();
};
const gitSettings = {
  GIT_CONFIG_GLOBAL: join(top, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
};
const onMain = (path: string) => git(github, "show", `main:${path}`);
const nameOnMain = () =>
  (JSON.parse(onMain("package.json")) as { name: string }).name;

function write(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}
const named = (name: string, owner = "@start", sentence = "A template.") => ({
  "package.json": JSON.stringify({ name }),
  "AGENTS.md": sentence,
  ".github/CODEOWNERS": `/src/ ${owner}\n`,
  "scripts/aws/shared.ts": `export const project = "${name}";\n`,
});

/** Puts on GitHub what it copies from the template. */
function createOnGitHub(files: Record<string, string> = named("acme-app")) {
  const seed = mkdtempSync(join(top, "seed-"));
  git(top, "init", "--quiet", "--bare", github);
  git(seed, "init", "--quiet");
  write(seed, {
    ...files,
    ".github/rulesets/main.json": readFileSync(
      ".github/rulesets/main.json",
      "utf8",
    ),
    ".gitignore": "node_modules\n",
    "docs/new-project.md": "The guide.",
    "scripts/aws/images.ts": `export async function newestImage() {
  const has = await fetch(process.env.STAND_IN + "/image").then((r) => r.text());
  if (has !== "yes") throw new Error("The registry has no image yet. Run \`pnpm aws push\` first");
}\n`,
  });
  git(seed, "add", "--all");
  git(seed, "commit", "--quiet", "--message", "Initial commit");
  git(seed, "push", "--quiet", github, "main");
  world.exists = true;
}

const notFound = { code: 1, error: "gh: Not Found (HTTP 404)" };
const workflows = ["ci", "deploy-preview", "deploy-production", "preview-pool"];

/** What `gh` answers. Anything it doesn't know fails, so that a new call has to be written here. */
function gh(words: string[], input: string): Answer {
  const line = words.join(" ");
  const path =
    words.find(
      (word, i) => i > 0 && /^(repos|users|orgs|user)(\/|$)/.test(word),
    ) ?? "";
  if (line.startsWith("repo view")) {
    return JSON.stringify({
      nameWithOwner: "org/start",
      isTemplate: true,
      url: join(top, "template"),
    });
  }
  if (line.startsWith("repo create")) {
    world.isPublic = words.includes("--public");
    createOnGitHub();
    return "";
  }
  if (line.startsWith("repo clone")) {
    git(top, "clone", "--quiet", github, words[3]!);
    return "";
  }
  if (line.startsWith("workflow disable")) {
    world.off.push(words[2]!);
    return "";
  }
  if (line.startsWith("secret list")) return "";
  if (line.startsWith("label list")) return world.labels.join("\n");
  if (line.startsWith("label create")) {
    world.labels.push(words[2]!);
    return "";
  }
  if (words[0] !== "api") return { code: 1, error: `unknown: gh ${line}` };

  if (path === "user") return "me";
  if (path === "users/me") return '{"type":"User"}';
  if (path.startsWith("repos/{owner}/{repo}/collaborators/me/"))
    return world.canWrite;
  if (path === "users/org") return '{"type":"Organization"}';
  if (path.startsWith("user/memberships/") || path === "orgs/org/teams/team")
    return "{}";
  if (path.startsWith("orgs/org/teams/team/repos/")) return world.canWrite;
  if (!path.startsWith(`repos/${repo}`) || !world.exists) return notFound;
  const rest = path.slice(`repos/${repo}`.length);
  if (rest === "") {
    return JSON.stringify({
      full_name: repo,
      private: !world.isPublic,
      template_repository: { full_name: world.from },
    });
  }
  const file = /^\/contents\/(.*)\?ref=main$/.exec(rest)?.[1];
  if (file) {
    const there = git(github, "ls-tree", "-r", "--name-only", "main");
    return there.split("\n").includes(file) ? onMain(file) : notFound;
  }
  if (rest.startsWith("/actions/workflows?")) {
    return JSON.stringify({
      workflows: workflows.map((name) => ({
        path: `.github/workflows/${name}.yml`,
        state: world.off.includes(`${name}.yml`)
          ? "disabled_manually"
          : "active",
      })),
    });
  }
  if (rest === "/commits/main") return git(github, "rev-parse", "main");
  if (rest.startsWith("/actions/workflows/ci.yml/runs")) {
    return `{"workflow_runs":[{"status":"completed","conclusion":"${world.ci}","html_url":"the-run"}]}`;
  }
  if (rest.startsWith("/rulesets")) {
    if (!world.rulesets || world.rulesets === "refused") {
      return {
        code: 1,
        error:
          "gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)",
      };
    }
    if (!words.includes("POST")) return "[]";
    return world.rulesets === "no queue" && input.includes("merge_queue")
      ? { code: 1, error: "gh: Validation Failed (HTTP 422)" }
      : "{}";
  }
  if (rest === "/private-vulnerability-reporting") return '{"enabled":false}';
  if (rest.startsWith("/actions/policies")) return '{"policies":[]}';
  if (rest.startsWith("/environments/staging")) {
    if (!world.connected) return notFound;
    return rest.endsWith("/secrets")
      ? '{"secrets":[{"name":"AWS_ACCOUNT_ID"}]}'
      : '{"branch_policies":[{"name":"main","type":"branch"}]}';
  }
  if (rest.startsWith("/deployments")) return world.releases;
  return { code: 1, error: `unknown: gh ${line}` };
}

function pnpm(words: string[], cwd: string): Answer {
  const [first, ...rest] = words;
  if (world.failing && words.join(" ").startsWith(world.failing)) {
    return { code: 1, error: "it failed" };
  }
  if (first === "install") {
    write(cwd, { "node_modules/.pnpm-workspace-state-v1.json": "{}" });
  }
  if (first === "init:project") {
    const [name = "", owner, sentence] = rest;
    write(cwd, named(name.toLowerCase().replaceAll(" ", "-"), owner, sentence));
  }
  if (first === "check") {
    world.meanwhile();
    if (!world.checksPass) return { code: 1, error: "FAILED  lint" };
  }
  if (rest[0] === "push") {
    world.onPush(cwd);
    world.hasImage = true;
  }
  if (rest[0] === "up") {
    return words.includes("--yes") || world.answerToPlan === "yes"
      ? "Its address will be …"
      : `Make these changes? Type yes: Nothing changed.`;
  }
  if (rest[0] === "github") world.connected = true;
  return "";
}

/** AWS, as far as the command asks it: who is signed in, two stacks, the registry, one parameter. */
function aws(target: string, body: string): Reply {
  const xml = (text: string, status = 200) => ({
    status,
    type: "text/xml",
    text,
  });
  const json = (value: object, status = 200) => ({
    status,
    type: "application/x-amz-json-1.1",
    text: JSON.stringify(value),
  });
  if (target.endsWith("DescribeRepositories")) {
    return world.registry
      ? json({ repositories: [{ repositoryName: "my-shop-images" }] })
      : json({ __type: "RepositoryNotFoundException", message: "none" }, 400);
  }
  if (target.endsWith("GetParameter")) {
    return world.hasEmailKey
      ? json({ Parameter: { Value: "x" } })
      : json({ __type: "AccessDeniedException", message: "no" }, 400);
  }
  const query = new URLSearchParams(body);
  if (query.get("Action") === "GetCallerIdentity") {
    return xml(
      `<GetCallerIdentityResponse><GetCallerIdentityResult><Account>1</Account></GetCallerIdentityResult></GetCallerIdentityResponse>`,
    );
  }
  const name = query.get("StackName") ?? "";
  const list = (items: [string, string][], key: string, value: string) =>
    items
      .map(
        ([k, v]) =>
          `<member><${key}>${k}</${key}><${value}>${v}</${value}></member>`,
      )
      .join("");
  const stack = (inside: string) =>
    xml(
      `<DescribeStacksResponse><DescribeStacksResult><Stacks><member><StackName>${name}</StackName><CreationTime>2027-01-01T00:00:00Z</CreationTime><StackStatus>${name.endsWith("-images") ? "CREATE_COMPLETE" : world.stageStatus}</StackStatus>${inside}</member></Stacks></DescribeStacksResult></DescribeStacksResponse>`,
    );
  if (name === "my-shop-stage-staging" && world.stage !== undefined) {
    return stack(
      `<Parameters>${list([["GitHubSubject", world.stage]], "ParameterKey", "ParameterValue")}</Parameters>`,
    );
  }
  if (name === "my-shop-images" && world.registry?.stack) {
    const { tag } = world.registry;
    return stack(
      `<Tags>${list([["project", "my-shop"], ...(tag ? [["repository", tag] as [string, string]] : [])], "Key", "Value")}</Tags>`,
    );
  }
  return xml(
    `<ErrorResponse><Error><Type>Sender</Type><Code>ValidationError</Code><Message>Stack with id ${name} does not exist</Message></Error></ErrorResponse>`,
    400,
  );
}

let awsCalls = 0;
const answerTo = (call: Call): Answer => {
  calls.push(call);
  try {
    if (call.program === "gh") return gh(call.args, call.input);
    if (call.program === "pnpm") return pnpm(call.args, call.cwd);
    return call.program === "claude" ? "[]" : "";
  } catch (error) {
    return { code: 1, error: String(error) };
  }
};
// Not Bun.serve: the tests of the app replace Response with the one of a browser
const server = createServer((request, response) => {
  let body = "";
  request.on("data", (part) => (body += part));
  request.on("end", () => {
    let reply: Reply;
    if (request.url === "/image") {
      reply = {
        status: 200,
        type: "text/plain",
        text: world.hasImage ? "yes" : "no",
      };
    } else if (request.url === "/call") {
      const text = JSON.stringify(answerTo(JSON.parse(body) as Call));
      reply = { status: 200, type: "application/json", text };
    } else {
      awsCalls++;
      reply = aws(String(request.headers["x-amz-target"] ?? ""), body);
    }
    response.writeHead(reply.status, { "content-type": reply.type });
    response.end(reply.text);
  });
});

beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  writeFileSync(
    join(top, "gitconfig"),
    "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n",
  );
  mkdirSync(join(top, "bin"));
  for (const program of ["gh", "pnpm", "docker", "claude"]) {
    const path = join(top, "bin", program);
    writeFileSync(
      path,
      `#!${process.execPath}
const args = process.argv.slice(2);
const input = args.includes("--input") ? await Bun.stdin.text() : "";
const answer = await fetch(process.env.STAND_IN + "/call", { method: "POST", body: JSON.stringify({
  program: "${program}", args, cwd: process.cwd(), input, tags: process.env.STAGE_TAGS ?? "" }) }).then((r) => r.json());
if (typeof answer === "string") console.log(answer);
else { console.error(answer.error); process.exit(answer.code); }
`,
    );
    chmodSync(path, 0o755);
  }
});
afterAll(() => {
  server.close();
  rmSync(top, { recursive: true, force: true });
});
beforeEach(() => {
  const place = mkdtempSync(join(top, "run-"));
  folder = join(place, "clones", "shop");
  github = join(place, "github", "org", "shop.git");
  mkdirSync(dirname(github), { recursive: true });
  world = fresh();
  calls = [];
  awsCalls = 0;
});

async function run(
  words: string[],
  {
    answer = "",
    env = {},
    cwd,
  }: { answer?: string; env?: Record<string, string>; cwd?: string } = {},
) {
  const {
    TEMPLATE_BRANCH: _,
    STAGE_TAGS: __,
    STAGE_REGISTRY: ___,
    AWS_PROFILE: ____,
    ...inherited
  } = process.env;
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const child = spawn(
    process.execPath,
    ["--no-env-file", command, ...words, "--folder", folder],
    {
      cwd,
      env: {
        ...inherited,
        ...gitSettings,
        PATH: `${join(top, "bin")}:${process.env.PATH}`,
        STAND_IN: address,
        AWS_ENDPOINT_URL: address,
        AWS_ACCESS_KEY_ID: "fake",
        AWS_SECRET_ACCESS_KEY: "fake",
        AWS_ACCOUNT_ID: "1",
        ...env,
      },
    },
  );
  let text = "";
  child.stdout.on("data", (part) => (text += part));
  child.stderr.on("data", (part) => (text += part));
  child.stdin.end(answer);
  const code = await new Promise((done) => child.on("close", done));
  // The command prints the folder of this checkout, which can have any name
  return { code, text: text.replaceAll(dirname(import.meta.dir), "template") };
}

const lines = (program: string) =>
  calls.filter((c) => c.program === program).map((c) => c.args.join(" "));
/** What changes something, on GitHub or through pnpm. */
const changes = () => [
  ...lines("gh").filter((line) =>
    /^(repo (create|clone)|workflow|label create|secret set|api .*--method)/.test(
      line,
    ),
  ),
  ...lines("pnpm").filter((line) => line !== "--version"),
];
const awsCommands = () =>
  lines("pnpm").filter((line) => line.startsWith("aws"));

it("changes nothing until somebody types yes", async () => {
  for (const answer of ["", "\n", "no\n", "y\n", "yes please\n"]) {
    const { text, code } = await run(args, { answer });
    expect(text).toContain("Go on?");
    expect(text).toContain("Nothing changed.");
    expect(code).toBe(0);
  }
  expect(changes()).toEqual([]);
  expect(existsSync(folder)).toBe(false);

  await run(args, { answer: "yes\n" });
  expect(changes()[0]).toStartWith("repo create");
  expect(nameOnMain()).toBe("my-shop");
});

it("makes a private project from nothing, and a second run changes nothing", async () => {
  const { text, code } = await run([...args, "--yes"]);
  expect(text).toContain("refused      Rules for main");
  expect(code).toBe(0);
  const [create] = changes();
  expect(create).toContain("--private");
  expect(create).not.toContain("--public");
  expect(world.off).toEqual([
    "deploy-preview.yml",
    "deploy-production.yml",
    "preview-pool.yml",
  ]);
  expect(world.labels).toEqual(["preview", "ready-for-dev"]);
  expect(nameOnMain()).toBe("my-shop");
  expect(git(folder, "rev-parse", "HEAD")).toBe(
    git(github, "rev-parse", "main"),
  );
  // The clone that the command worked in is gone
  expect(readdirSync(dirname(folder))).toEqual(["shop"]);
  expect(awsCommands()).toEqual([]);
  expect(awsCalls).toBe(0);

  calls = [];
  const again = await run([...args, "--yes"]);
  expect(again.text).toContain("This run changed nothing.");
  expect(changes()).toEqual([]);
});

it("makes a public project only when asked, and then lets Gate guard run", async () => {
  world.rulesets = "no queue";
  const { text } = await run([...args, "--yes", "--public"]);
  expect(changes()[0]).toContain("--public");
  expect(lines("gh")).toContain(
    "api --method POST repos/org/shop/actions/policies --input -",
  );
  expect(lines("gh")).toContain(
    "api --method PUT repos/org/shop/private-vulnerability-reporting",
  );
  const sent = calls.filter(
    (c) => c.args.includes("POST") && c.args.join(" ").includes("rulesets"),
  );
  expect(sent.map(({ input }) => input.includes("merge_queue"))).toEqual([
    true,
    false,
  ]);
  for (const { input } of sent) {
    expect(input).toContain("Gate guard");
    expect(input).not.toContain("Deploy preview");
  }
  expect(text).toContain("refused      Merge queue");
});

it("pushes only after green checks, with the name in place", async () => {
  let before = "";
  world.meanwhile = () => {
    before = nameOnMain();
  };
  await run([...args, "--yes"]);
  expect(before).toBe("acme-app");
  expect(lines("pnpm").slice(1, 4)).toEqual([
    "install --frozen-lockfile",
    "init:project My Shop @org/team Sells things.",
    "check",
  ]);
});

it("pushes nothing when the checks fail, and the next run uses the new arguments", async () => {
  world.checksPass = false;
  const wrong = await run([repo, "My Shpo", "@org/team", "Typo.", "--yes"]);
  expect(wrong.code).toBe(1);
  expect(wrong.text).toContain("nothing was pushed");
  expect(nameOnMain()).toBe("acme-app");
  expect(
    existsSync(dirname(folder)) ? readdirSync(dirname(folder)) : [],
  ).toEqual([]);

  world.checksPass = true;
  const right = await run([...args, "--yes"]);
  expect(right.text).toContain("Name: my-shop");
  expect(nameOnMain()).toBe("my-shop");
  expect(onMain("AGENTS.md")).toBe("Sells things.");
  expect(onMain(".github/CODEOWNERS")).toContain("@org/team");
  expect(git(folder, "show", "HEAD:package.json")).toContain("my-shop");
});

it("says what main has otherwise, and doesn't push it again", async () => {
  createOnGitHub(named("my-shop", "@org/team", "Sells things."));
  const before = git(github, "rev-parse", "main");
  const { text } = await run([repo, "My Shop", "@org/team", "Buys.", "--yes"]);
  expect(text).toContain("but not this sentence about it. Nothing was changed");
  expect(git(github, "rev-parse", "main")).toBe(before);
});

it("doesn't ignore --public for a repository that is private", async () => {
  createOnGitHub();
  const { text, code } = await run([...args, "--yes", "--public"]);
  expect(text).toContain("is there and private");
  expect(code).toBe(1);
  expect(changes()).toEqual([]);
});

it("goes on without the file of the rules", async () => {
  createOnGitHub(named("my-shop", "@org/team", "Sells things."));
  const other = join(dirname(github), "other");
  git(top, "clone", "--quiet", github, other);
  git(other, "rm", "--quiet", ".github/rulesets/main.json");
  git(other, "commit", "--quiet", "--message", "no rules");
  git(other, "push", "--quiet", "origin", "main");
  const { text, code } = await run([...args, "--yes"]);
  expect(text).toContain("skipped      Rules for main");
  expect(code).toBe(0);
});

it("commits as the person, also when git knows them only in the template", async () => {
  const config = join(top, "elsewhere");
  writeFileSync(config, "[init]\n\tdefaultBranch = main\n");
  const place = join(top, "knows");
  git(top, "init", "--quiet", place);
  git(place, "config", "user.name", "Only Here");
  git(place, "config", "user.email", "here@example.com");
  await run([...args, "--yes"], {
    env: { GIT_CONFIG_GLOBAL: config },
    cwd: place,
  });
  expect(git(github, "log", "-1", "--format=%an %ae", "main")).toBe(
    "Only Here here@example.com",
  );
});

it("never pushes over what somebody else pushed", async () => {
  createOnGitHub();
  let theirs = "";
  world.meanwhile = () => {
    const other = join(dirname(github), "other");
    git(top, "clone", "--quiet", github, other);
    write(other, { "theirs.txt": "mine" });
    git(other, "add", "--all");
    git(other, "commit", "--quiet", "--message", "theirs");
    git(other, "push", "--quiet", "origin", "main");
    theirs = git(github, "rev-parse", "main");
  };
  const { code } = await run([...args, "--yes"]);
  expect(code).toBe(1);
  expect(theirs).not.toBe("");
  expect(git(github, "rev-parse", "main")).toBe(theirs);
});

it("leaves a clone that is there alone, whatever is in it", async () => {
  createOnGitHub();
  git(top, "clone", "--quiet", github, folder);
  write(folder, { "committed.txt": "x" });
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "--message", "not pushed");
  write(folder, { ...named("my-shop"), "secret.txt": "not tracked" });
  const state = () => [
    git(folder, "rev-parse", "HEAD"),
    git(folder, "status", "--porcelain"),
    git(folder, "stash", "list"),
  ];
  const before = state();

  const { text, code } = await run([...args, "--yes"]);
  expect(code).toBe(0);
  expect(text).toContain("which is there and stays as it is");
  expect(text).toContain("git pull");
  expect(state()).toEqual(before);
  expect(nameOnMain()).toBe("my-shop");
  const files = git(github, "ls-tree", "-r", "--name-only", "main").split("\n");
  expect(files).not.toContain("secret.txt");
  expect(files).not.toContain("committed.txt");
});

it("stops before the question at what belongs to somebody else", async () => {
  const stops = async (why: string, words = args) => {
    const { text, code } = await run([...words, "--yes"]);
    expect(text).toContain(why);
    expect(text).not.toContain("from org/start:");
    // One line, after an empty one
    expect(text.trim().split("\n")).toHaveLength(1);
    expect(code).toBe(1);
    expect(changes()).toEqual([]);
  };
  await stops("start with a letter", [repo, "3D", "@org/team", "x"]);
  await stops("no team @org/none", [repo, "My Shop", "@org/none", "x"]);
  createOnGitHub(named("bank"));
  await stops('is the project "bank"');
  world.from = "org/other";
  await stops("wasn't made from this template");
});

it("shows the branch of TEMPLATE_BRANCH, and never reads it as an option", async () => {
  const template = join(top, "template");
  git(top, "init", "--quiet", template);
  write(template, { ...named("acme-app"), "tried.txt": "x" });
  git(template, "add", "--all");
  git(template, "commit", "--quiet", "--message", "x");
  git(template, "branch", "try-me");

  const marker = join(top, "ran");
  const env = {
    TEMPLATE_BRANCH: `--upload-pack=touch ${marker};git-upload-pack`,
  };
  const bad = await run([...args, "--yes"], { env });
  expect(bad.code).toBe(1);
  expect(existsSync(marker)).toBe(false);

  const { text } = await run([...args, "--yes"], {
    env: { TEMPLATE_BRANCH: "try-me" },
  });
  const [plan = ""] = text.split("CI       wait");
  expect(plan).toContain("of the branch try-me of the template");
  expect(git(github, "ls-tree", "--name-only", "main")).toContain("tried.txt");
});

const all = [
  "aws push --yes",
  "aws up staging --github --cloudfront --yes",
  "aws github staging",
];

it("creates the staging with these three commands and no other", async () => {
  const { text, code } = await run([...args, "--yes", "--aws"]);
  expect(code).toBe(0);
  expect(awsCommands()).toEqual(all);
  const [push, up] = calls.filter((c) => c.args[0] === "aws");
  // Under the name that was looked up, and with the mark that a later run looks for
  expect(push?.tags).toBe("repository=org/shop");
  expect(up?.tags).toBe("");
  expect(text).toContain("done         Staging on AWS");
});

it("asks again at the plan of the stage, and a no ends there", async () => {
  world.answerToPlan = "no";
  const { text } = await run([...args, "--aws"], { answer: "yes\n" });
  expect(awsCommands()).toEqual([
    "aws push --yes",
    "aws up staging --github --cloudfront",
  ]);
  expect(text).toContain("skipped      Staging on AWS");
});

it("goes on with a registry and a stage that are this repository's", async () => {
  world.registry = { tag: repo, stack: true };
  world.hasImage = true;
  await run([...args, "--yes", "--aws"]);
  expect(awsCommands()).toEqual(all.slice(1));

  calls = [];
  world.stage = `repo:${repo}:environment:staging`;
  const { text } = await run([...args, "--yes", "--aws"]);
  expect(awsCommands()).toEqual([]);
  expect(text).toContain("already done Staging on AWS");

  expect(text).toContain("need a key of Resend");
  world.hasEmailKey = true;
  const withKey = await run([...args, "--yes", "--aws"]);
  expect(withKey.text).not.toContain("need a key of Resend");

  // GitHub still has the releases and the environment of a stage that was deleted
  world.stage = undefined;
  world.releases = '[{"id":1}]';
  const again = await run([...args, "--yes", "--aws"]);
  expect(again.text).toContain("deploy-staging.yml");
  expect(awsCommands()).toEqual(all.slice(1));
});

it("stops before any change when the names on AWS are somebody else's", async () => {
  const stops = async (why: string) => {
    const { text, code } = await run([...args, "--yes", "--aws"]);
    expect(text).toContain(why);
    expect(code).toBe(1);
    expect(changes()).toEqual([]);
  };
  world.stage = "repo:org/other:environment:staging";
  await stops("a staging with this product's name that belongs to");
  world.stage = undefined;
  world.registry = { tag: "org/other", stack: true };
  await stops("a registry with this product's name that belongs to org/other");
  world.registry = { stack: true };
  await stops("doesn't say whose it is");
  world.registry = { stack: false };
  await stops("doesn't say whose it is");
});

it("stops when the project has another name on AWS than the one looked up", async () => {
  createOnGitHub({
    ...named("my-shop", "@org/team", "Sells things."),
    "scripts/aws/shared.ts": 'export const project = "bank";\n',
  });
  const { text } = await run([...args, "--yes", "--aws"]);
  expect(text).toContain("is called bank on AWS");
  expect(awsCommands()).toEqual([]);
});

it("stops at a staging that isn't whole, before any change", async () => {
  world.stage = `repo:${repo}:environment:staging`;
  for (const [status, why] of [
    ["ROLLBACK_COMPLETE", "delete-stack"],
    ["UPDATE_IN_PROGRESS", "Wait until AWS has finished"],
  ] as const) {
    world.stageStatus = status;
    const { text, code } = await run([...args, "--yes", "--aws"]);
    expect(text).toContain(status);
    expect(text).toContain(why);
    expect(code).toBe(1);
  }
  // Without a role for GitHub nobody knows whose it is, and `up` would refuse it
  world.stage = "";
  world.stageStatus = "UPDATE_ROLLBACK_FAILED";
  const nobodys = await run([...args, "--yes", "--aws"]);
  expect(nobodys.text).toContain("don't delete it");
  expect(nobodys.text).not.toContain("pnpm aws up");
  // Somebody else's gets no advice on how to delete it
  world.stage = "repo:org/other:environment:staging";
  world.stageStatus = "ROLLBACK_COMPLETE";
  const theirs = await run([...args, "--yes", "--aws"]);
  expect(theirs.text).toContain("belongs to");
  expect(theirs.text).not.toContain("delete-stack");
  expect(changes()).toEqual([]);
});

it("stops at the command of AWS that fails, and doesn't call it done", async () => {
  for (const [i, why] of [
    "The image isn't in the registry",
    "The stage isn't ready",
    "GitHub can't release to the stage",
  ].entries()) {
    calls = [];
    world.hasImage = false;
    world.failing = all[i]!;
    const { text, code } = await run([...args, "--yes", "--aws"]);
    expect(text).toContain(`Stopped: ${why}`);
    expect(text).not.toContain("done         Staging on AWS");
    expect(code).toBe(1);
    expect(awsCommands()).toEqual(all.slice(0, i + 1));
  }
});

it("builds the image from main, and not from the clone of a person", async () => {
  createOnGitHub(named("my-shop", "@org/team", "Sells things."));
  git(top, "clone", "--quiet", github, folder);
  write(folder, { "mine.txt": "not pushed" });
  let built: string[] = [];
  let head = "";
  world.onPush = (cwd) => {
    built = readdirSync(cwd);
    head = git(cwd, "rev-parse", "HEAD");
  };
  await run([...args, "--yes", "--aws"]);
  expect(head).toBe(git(github, "rev-parse", "main"));
  expect(built).toContain("package.json");
  expect(built).not.toContain("mine.txt");
  for (const call of calls.filter((c) => c.args[0] === "aws")) {
    expect(call.cwd).not.toBe(folder);
  }
});

it("stops when CI is red on main, before the labels and AWS", async () => {
  world.ci = "failure";
  const { text, code } = await run([...args, "--yes", "--aws"]);
  expect(text).toContain("CI ended in failure on main: the-run");
  expect(code).toBe(1);
  expect(world.labels).toEqual([]);
  expect(awsCommands()).toEqual([]);
});

it("says that the packages are missing after an install that stopped", async () => {
  createOnGitHub(named("my-shop", "@org/team", "Sells things."));
  const left = "Install the packages in your clone";
  world.failing = "install";
  const stopped = await run([...args, "--yes"]);
  expect(stopped.text).toContain("The packages can't be installed");
  expect(stopped.code).toBe(1);

  const again = await run([...args, "--yes"]);
  expect(again.text).toContain(left);
  write(folder, { "node_modules/.pnpm-workspace-state-v1.json": "{}" });
  expect((await run([...args, "--yes"])).text).not.toContain(left);
});

it("makes the final list from main, and not from an old clone", async () => {
  createOnGitHub(named("my-shop", "@org/team", "Sells things."));
  git(top, "clone", "--quiet", github, folder);
  const guide = "docs/remove-guide";
  git(folder, "rm", "--quiet", "docs/new-project.md");
  expect((await run([...args, "--yes"])).text).toContain(guide);

  git(folder, "commit", "--quiet", "--message", "no guide");
  git(folder, "push", "--quiet", "origin", "main");
  git(folder, "reset", "--quiet", "--keep", "HEAD~1");
  expect((await run([...args, "--yes"])).text).not.toContain(guide);
});

it("asks for access only for somebody who owns the code", async () => {
  createOnGitHub(named("my-shop", "@org/team", "Sells things."));
  world.canWrite = "false";
  const access = "/settings/access";
  expect((await run([...args, "--yes"])).text).toContain(access);
  const other = await run([repo, "My Shop", "@me", "Sells things.", "--yes"]);
  expect(other.text).toContain("but not the code owner @me");
  expect(other.text).not.toContain(access);
});

it("shows the registry of STAGE_REGISTRY in the plan", async () => {
  const env = { STAGE_REGISTRY: "try-images" };
  const { text } = await run([...args, "--aws"], { env });
  expect(text).toContain("in the registry try-images");
});
