/**
 * From nothing to a repository ready to work in. Run it from a clone of the template:
 *
 *   pnpm new:project GELLIFY/my-product "My Product" @GELLIFY/my-team "What it does and who uses it."
 *
 * It looks at what is there before each step, so running it again changes only what is missing. What
 * it decides is in scripts/lib/new-project.ts, and what it leaves to a person in docs/new-project.md.
 *
 * To try a change to the template before it is on main, push its branch and set TEMPLATE_BRANCH=<branch>:
 * the new project then starts with the files of that branch.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

import { ownerWarning } from "./lib/init-project";
import {
  adaptRules,
  allowsGateGuard,
  ciState,
  type Found,
  gatePolicy,
  hasPlugin,
  hasPreviews,
  isAddressOf,
  isStageConnected,
  knowsWorkflows,
  labelsToCreate,
  missingRules,
  nameFrom,
  parseRequest,
  otherStaging,
  planRefusal,
  repositoryState,
  type Request,
  type Ruleset,
  type Run,
  saidNo,
  usage,
  whatIsLeft,
  type Workflow,
  workflowsToTurnOff,
} from "./lib/new-project";

/** What a person has to read, without the lines of the code. */
class Stop extends Error {}
const stop = (message: string): never => {
  throw new Stop(message);
};

/** Runs a program and returns what it prints. */
function read(program: string, args: string[], cwd?: string, input?: unknown) {
  const { status, error, stdout, stderr } = spawnSync(program, args, {
    cwd,
    encoding: "utf8",
    input: input === undefined ? undefined : JSON.stringify(input),
    maxBuffer: 64 * 1024 * 1024,
  });
  if (error) throw error;
  if (status !== 0) throw new Error(stderr.trim() || `${program} failed`);
  return stdout.trim();
}
const gh = (...args: string[]) => read("gh", args);
const get = <T>(path: string) => JSON.parse(gh("api", path)) as T;
const send = (method: string, path: string, body?: unknown) =>
  body === undefined
    ? gh("api", "--method", method, path)
    : read(
        "gh",
        ["api", "--method", method, path, "--input", "-"],
        undefined,
        body,
      );

/** The answer, or undefined when GitHub says that it isn't there. */
function find<T>(ask: () => T): T | undefined {
  try {
    return ask();
  } catch (error) {
    if (String(error).includes("(HTTP 404)")) return undefined;
    throw error;
  }
}

/** Runs a program that a person watches, and returns what it printed. */
async function show(program: string, args: string[], cwd: string) {
  console.log(`\n$ ${[program, ...args].join(" ")}`);
  const child = spawn(program, args, {
    cwd,
    // It may ask something
    stdio: ["inherit", "pipe", "pipe"],
  });
  let text = "";
  child.stdout.on("data", (part: Buffer) => {
    text += part;
    process.stdout.write(part);
  });
  child.stderr.on("data", (part: Buffer) => {
    text += part;
    process.stderr.write(part);
  });
  const code = await new Promise<number | null>((done, fail) => {
    child.on("error", fail);
    child.on("close", done);
  });
  return { ok: code === 0, text };
}

/** Like `show`, for what must work. */
async function must(program: string, args: string[], cwd: string, or: string) {
  if (!(await show(program, args, cwd)).ok) stop(or);
}

const pause = (seconds: number) =>
  new Promise((done) => setTimeout(done, seconds * 1000));

/** Asks GitHub again until there is an answer. One request that fails on the way doesn't matter. */
async function waitFor<T>(
  ask: () => T | undefined,
  { minutes, every, or }: { minutes: number; every: number; or: string },
): Promise<T> {
  const giveUp = Date.now() + minutes * 60_000;
  for (;;) {
    let failed = "";
    try {
      const answer = ask();
      if (answer !== undefined) return answer;
    } catch (error) {
      if (error instanceof Stop) throw error;
      failed = ` ${error instanceof Error ? error.message : String(error)}`;
    }
    if (Date.now() > giveUp) stop(or + failed);
    await pause(every);
  }
}

type Outcome = "done" | "already done" | "skipped" | "refused";
const steps: string[] = [];
function report(name: string, outcome: Outcome, why: string) {
  const line = `${outcome.padEnd(13)}${name}: ${why}`;
  steps.push(line);
  console.log(`\n${line}`);
}

const root = resolve(import.meta.dir, "..");
const packageName = (json: string) =>
  (JSON.parse(json) as { name?: string }).name ?? "";

async function main() {
  const began = Date.now();
  const parsed = parseRequest(process.argv.slice(2));
  if (typeof parsed === "string") return stop(`${parsed}\n\n${usage}`);
  const request = parsed;
  const { repo, slug, owner } = request;
  const [account = "", name = ""] = repo.split("/");

  // ---- Everything that can stop it before the first change ----

  let me = "";
  try {
    me = gh("api", "user", "--jq", ".login");
  } catch (error) {
    const reason = String(error);
    if (reason.includes("ENOENT")) {
      stop("Install GitHub's command, gh: https://cli.github.com");
    }
    stop(
      /gh auth login|HTTP 401/.test(reason)
        ? "You are not signed in to GitHub. Run: gh auth login"
        : `GitHub doesn't answer. ${reason}`,
    );
  }
  for (const [tool, flag] of [
    ["git", "--version"],
    ["pnpm", "--version"],
    ...(request.aws ? [["docker", "info"]] : []),
  ] as [string, string][]) {
    if (spawnSync(tool, [flag], { stdio: "ignore" }).status !== 0) {
      stop(
        tool === "docker"
          ? "Start Docker. --aws needs it."
          : `Install ${tool}.`,
      );
    }
  }
  if (!spawnSync("git", ["config", "user.email"]).stdout.toString().trim()) {
    stop(
      'Tell git who you are: git config --global user.email "you@example.com"',
    );
  }

  const here = JSON.parse(
    read(
      "gh",
      ["repo", "view", "--json", "nameWithOwner,isTemplate,url"],
      root,
    ),
  ) as { nameWithOwner: string; isTemplate: boolean; url: string };
  if (!here.isTemplate) {
    stop(`${here.nameWithOwner} isn't a template. Run this in a clone of one.`);
  }
  const template = {
    repo: here.nameWithOwner,
    packageName: packageName(readFileSync(join(root, "package.json"), "utf8")),
  };
  if (slug === template.packageName) {
    stop(`"${request.name}" is the name of the template. Choose another one.`);
  }

  const look = (): Found | undefined => {
    const found = find(() =>
      get<{ full_name: string; template_repository?: { full_name: string } }>(
        `repos/${repo}`,
      ),
    );
    if (!found) return undefined;
    // After a rename GitHub answers with the repository under its new name
    if (found.full_name.toLowerCase() !== repo.toLowerCase()) {
      stop(`${repo} is now ${found.full_name}. Use that name.`);
    }
    const json = find(() => readMain("package.json"));
    return {
      template: found.template_repository?.full_name,
      packageName: json && packageName(json),
    };
  };
  const readMain = (path: string) =>
    gh(
      "api",
      "-H",
      "Accept: application/vnd.github.raw+json",
      `repos/${repo}/contents/${path}?ref=main`,
    );
  const state = repositoryState(look(), request, template);
  if (typeof state === "object") return stop(state.stop);

  const person = find(() => get<{ type: string }>(`users/${account}`));
  if (!person) stop(`GitHub has no account ${account}.`);
  const isOrganization = person!.type === "Organization";
  if (state === "missing") {
    if (!isOrganization && account.toLowerCase() !== me.toLowerCase()) {
      stop(`${account} is another person. Use ${me}/${name}.`);
    }
    if (
      isOrganization &&
      !find(() => get(`user/memberships/orgs/${account}`))
    ) {
      stop(`You are not a member of ${account}, so you can't create ${repo}.`);
    }
  }

  const [ownerAccount = "", team] = owner.slice(1).split("/");
  if (team) {
    if (ownerAccount.toLowerCase() !== account.toLowerCase()) {
      stop(
        `The team ${owner} can't own code in ${repo}. Use a team of ${account}.`,
      );
    }
    if (!find(() => get(`orgs/${ownerAccount}/teams/${team}`))) {
      stop(
        `GitHub shows you no team ${owner}. Create it, or give another code owner.`,
      );
    }
  } else if (
    find(() => get<{ type: string }>(`users/${ownerAccount}`))?.type !== "User"
  ) {
    stop(
      `GitHub has no person ${owner}. Give a code owner that exists, such as @${me}.`,
    );
  }

  let folder = resolve(
    // Where the person is, and not where pnpm runs this
    ...(request.folder
      ? [process.env.INIT_CWD ?? process.cwd(), request.folder]
      : [root, "..", name]),
  );
  const isCloned = existsSync(folder);
  if (isCloned && state === "missing") {
    // Also a clone of a deleted repository with this name: a new one has another history
    stop(`${folder} exists, and ${repo} doesn't. Use --folder <path>.`);
  }
  if (isCloned) {
    let address = "";
    try {
      // Not the repository around it, if the folder is inside one
      if (existsSync(join(folder, ".git"))) {
        address = read("git", ["remote", "get-url", "origin"], folder);
      }
    } catch {}
    if (!isAddressOf(address, repo)) {
      stop(
        `${folder} exists and isn't a clone of ${repo}. Use --folder <path>.`,
      );
    }
  }
  if (request.aws) await checkAws(request);

  // ---- The question ----

  const visibility = request.isPublic ? "public" : "private";
  console.log(`${repo}, from ${template.repo}:

  GitHub   ${
    state === "missing"
      ? `create it, ${visibility}`
      : "it is there, and comes from the template: do only what is missing"
  }
  Clone    ${folder}${isCloned ? ", which is there" : ""}
  Name     ${request.name} (${slug}), code owner ${owner}${
    state === "named"
      ? ": it has the name already"
      : `
           turn off the workflows that need AWS, run the checks, push to main`
  }
  CI       wait until it is green on main
  Then     the labels, and the rules for main${
    request.aws
      ? `
  AWS      with the profile ${process.env.AWS_PROFILE ?? "of your shell"}: put a first image in the registry ${slug}-images,
           then show the plan of the stage "staging" and ask again`
      : ""
  }
`);
  if (!request.yes && !(await confirm("Go on?"))) {
    console.log("Nothing changed.");
    return;
  }

  // ---- The repository and its name ----

  if (state === "missing") {
    gh(
      "repo",
      "create",
      repo,
      `--${visibility}`,
      "--template",
      template.repo,
      "--description",
      request.description,
    );
    report("Repository", "done", `created, ${visibility}`);
  } else {
    report("Repository", "already done", "it is there");
  }
  // GitHub fills it after it has answered
  await waitFor(() => look()?.packageName, {
    minutes: 3,
    every: 2,
    or: `GitHub didn't put the files of the template in ${repo}.`,
  });
  const facts = get<{ private: boolean }>(`repos/${repo}`);

  if (isCloned) {
    report("Clone", "already done", folder);
  } else {
    gh("repo", "clone", repo, folder, "--", "--quiet");
    report("Clone", "done", folder);
  }
  // As Claude writes it down, for the plugin
  folder = realpathSync(folder);

  const readWorkflows = () =>
    get<{ workflows: Workflow[] }>(
      `repos/${repo}/actions/workflows?per_page=100`,
    ).workflows;
  const named = state === "named";
  const connected = gh(
    "secret",
    "list",
    "--repo",
    repo,
    "--json",
    "name",
    "--jq",
    ".[].name",
  )
    .split("\n")
    .includes("AWS_ACCOUNT_ID");
  const known = await waitFor(
    () => {
      const workflows = readWorkflows();
      return named || knowsWorkflows(workflows) ? workflows : undefined;
    },
    { minutes: 3, every: 3, or: "GitHub doesn't list the workflows yet." },
  );
  const off = workflowsToTurnOff(known, { named, connected });
  for (const file of off) gh("workflow", "disable", file, "--repo", repo);
  if (off.length > 0) {
    report("Workflows that need AWS", "done", `turned off ${off.join(", ")}`);
  } else if (connected) {
    report("Workflows that need AWS", "skipped", "the project has AWS");
  } else {
    report(
      "Workflows that need AWS",
      "already done",
      hasPreviews(known) ? "left as somebody set them" : "they are off",
    );
  }

  if (named) {
    report("Name", "already done", `main has the name ${slug}`);
  } else {
    await giveName();
    report("Name", "done", `${slug}, with green checks, pushed to main`);
  }

  // ---- What GitHub does with it ----

  // Right after a push GitHub may still answer with the commit before
  const head = named
    ? gh("api", `repos/${repo}/commits/main`, "--jq", ".sha")
    : read("git", ["rev-parse", "HEAD"], folder);
  const runs = () =>
    get<{ workflow_runs: Run[] }>(
      `repos/${repo}/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${head}`,
    ).workflow_runs;
  await waitFor(() => (ciState(runs()) === "none" ? undefined : true), {
    minutes: 5,
    every: 5,
    or: `No CI started on main of ${repo}. Look at its Actions page.`,
  });
  const waited = ciState(runs()) === "running";
  if (waited) console.log("\nWaiting for CI on main…");
  const ended = await waitFor(
    () => {
      const now = runs();
      return ["green", "red"].includes(ciState(now)) ? now : undefined;
    },
    { minutes: 30, every: 10, or: "CI is still running after 30 minutes." },
  );
  if (ciState(ended) === "red") {
    stop(`CI ended in ${ended[0]!.conclusion} on main: ${ended[0]!.html_url}`);
  }
  report(
    "CI",
    waited ? "done" : "already done",
    `green on ${head.slice(0, 7)}`,
  );

  const missing = labelsToCreate(
    gh(
      "label",
      "list",
      "--repo",
      repo,
      "--limit",
      "1000",
      "--json",
      "name",
      "--jq",
      ".[].name",
    ).split("\n"),
  );
  for (const [label, description] of missing) {
    gh("label", "create", label, "--repo", repo, "--description", description);
  }
  if (missing.length > 0) {
    const names = missing.map(([label]) => label);
    report("Labels", "done", `created ${names.join(" and ")}`);
  } else {
    report("Labels", "already done", "preview and ready-for-dev");
  }

  // Before the rules, which require Gate guard
  const gatePolicyMissing = !facts.private && !allowGateGuard();
  if (facts.private) {
    const why = "only a public repository needs it";
    report("Policy for Gate guard", "skipped", why);
    report("Private vulnerability reporting", "skipped", why);
  } else {
    const path = `repos/${repo}/private-vulnerability-reporting`;
    const isOn = get<{ enabled: boolean }>(path).enabled;
    if (!isOn) send("PUT", path);
    const outcome = isOn ? "already done" : "done";
    report("Private vulnerability reporting", outcome, "it is on");
  }

  protectMain();

  let staging = isConnected();
  if (!request.aws) {
    const why = staging
      ? "without --aws nothing looks at AWS. GitHub releases to staging"
      : "nothing was touched there. Later: the same command with --aws";
    report("Staging on AWS", "skipped", why);
  } else if (staging) {
    report("Staging on AWS", "already done", "GitHub can release to it");
  } else {
    staging = await createStaging();
  }

  // ---- What is left ----

  const isIn = (path: string) => existsSync(join(folder, path));
  const sender = "src/server/services/email-service.ts";
  const left = whatIsLeft(request, {
    folder,
    // {owner} and {repo} come from the folder
    ownerWarning: ownerWarning(owner, (args) => read("gh", args, folder)),
    gatePolicyMissing,
    pluginMissing: !hasClaudePlugin(),
    envMissing: !isIn(".env"),
    senderUnchanged:
      isIn(sender) &&
      readFileSync(join(folder, sender), "utf8").includes(
        `noreply@${slug}.gellify.dev`,
      ),
    guideThere: isIn("docs/new-project.md"),
    staging: !staging
      ? "none"
      : get<unknown[]>(`repos/${repo}/deployments?environment=staging`).length
        ? "released"
        : "empty",
  });
  const took = Math.round((Date.now() - began) / 1000);
  console.log(`
What happened, in ${Math.floor(took / 60)} min ${took % 60} s:

${steps.join("\n")}
${steps.some((line) => line.startsWith("done")) ? "" : "\nThis run changed nothing.\n"}
What is left to you:
`);
  for (const [i, { what, how }] of left.entries()) {
    console.log(`${i + 1}. ${what}\n   ${how}`);
  }
  console.log(`\nhttps://github.com/${repo}`);

  // ---- The longer steps ----

  /** Gives the clone its name, and pushes it when the checks pass. */
  async function giveName() {
    const git = (...args: string[]) => read("git", args, folder);
    const branch = git("branch", "--show-current");
    if (branch !== "main") {
      stop(`${folder} is on "${branch}". Run there: git switch main`);
    }
    let from = nameFrom({
      committed: packageName(git("show", "HEAD:package.json")) === slug,
      initDone: !existsSync(join(folder, "scripts/init-project.ts")),
      dirty: git("status", "--porcelain") !== "",
    });
    if (from === "redo") {
      git("stash", "push", "--include-untracked", "--message", "new:project");
      console.log(
        "\nAn earlier run stopped halfway. Its changes are in `git stash list`.",
      );
      from = "start";
    }
    if (from === "start") {
      const branchToTry = process.env.TEMPLATE_BRANCH;
      if (branchToTry) {
        git("fetch", "--quiet", here.url, branchToTry);
        git("read-tree", "-u", "--reset", "FETCH_HEAD");
        if (git("status", "--porcelain")) {
          git("commit", "--quiet", "--message", `chore: try ${branchToTry}`);
        }
      }
      await must(
        "pnpm",
        ["install", "--frozen-lockfile"],
        folder,
        "The packages can't be installed.",
      );
      await must(
        "pnpm",
        ["init:project", request.name, owner, request.description],
        folder,
        "The project has no name yet.",
      );
    }
    if (from !== "push") {
      await must(
        "pnpm",
        ["check"],
        folder,
        `The checks fail. Fix them in ${folder}, without a commit.`,
      );
      git("add", "--all");
      git(
        "commit",
        "--quiet",
        "--message",
        `chore: start ${request.name} from the template`,
      );
    }
    git("push", "--quiet", "origin", "main");
  }

  /** Returns whether `Gate guard` can run. */
  function allowGateGuard() {
    const title = "Policy for Gate guard";
    const path = `repos/${repo}/actions/policies`;
    try {
      const { policies } = get<{ policies: { id: number }[] }>(
        `${path}?per_page=100`,
      );
      const isThere = policies.some(({ id }) =>
        allowsGateGuard(get(`${path}/${id}`)),
      );
      if (!isThere) send("POST", path, gatePolicy);
      const outcome = isThere ? "already done" : "done";
      report(title, outcome, "it may run on pull_request_target");
      return true;
    } catch (error) {
      const [reason = ""] = String(error).split("\n");
      report(title, "refused", reason);
      return false;
    }
  }

  function protectMain() {
    const title = "Rules for main";
    const path = `repos/${repo}/rulesets`;
    const file = JSON.parse(readMain(".github/rulesets/main.json")) as Ruleset;
    const previews = hasPreviews(readWorkflows());
    const without = previews ? "" : ", without the previews' checks";
    const wanted = adaptRules(file, { previews, queue: true });
    try {
      const there = get<{ id: number; name: string }[]>(
        `${path}?per_page=100&includes_parents=false`,
      ).find((ruleset) => ruleset.name === file.name);
      if (there) {
        const lacks = missingRules(get(`${path}/${there.id}`), wanted);
        report(
          title,
          "already done",
          lacks.length > 0
            ? `left as they are. They differ from the file: ${lacks.join(", ")}`
            : `"${file.name}"`,
        );
        return;
      }
      try {
        send("POST", path, wanted);
        report(title, "done", `with the merge queue${without}`);
      } catch (error) {
        // What GitHub says about a rule it doesn't have here isn't documented, so try without it
        if (!String(error).includes("(HTTP 422)")) throw error;
        send("POST", path, adaptRules(file, { previews, queue: false }));
        report(title, "done", `a pull request and its checks${without}`);
        report(
          "Merge queue",
          "refused",
          "this repository can't have one. A person merges, see docs/agents/landing.md",
        );
      }
    } catch (error) {
      const refusal = planRefusal(error);
      if (!refusal) throw error;
      report(
        title,
        "refused",
        `GitHub says "${refusal}" A person merges, see docs/agents/landing.md`,
      );
    }
  }

  function hasClaudePlugin() {
    try {
      const list = read("claude", ["plugin", "list", "--json"], folder);
      return hasPlugin(JSON.parse(list), folder);
    } catch {
      return false;
    }
  }

  function isConnected() {
    const path = `repos/${repo}/environments/staging`;
    const rules = find(() =>
      get<{ branch_policies: { name: string; type: string }[] }>(
        `${path}/deployment-branch-policies`,
      ),
    );
    if (!rules) return false;
    const { secrets } = get<{ secrets: { name: string }[] }>(`${path}/secrets`);
    return isStageConnected(
      rules.branch_policies,
      secrets.map((secret) => secret.name),
    );
  }

  /** Asks with the code of the new project, which knows the name of its own registry. */
  async function hasImage() {
    const { newestImage } = (await import(
      join(folder, "scripts/aws/images.ts")
    )) as typeof import("./aws/images");
    try {
      await newestImage();
      return true;
    } catch (error) {
      if (String(error).includes("Run `pnpm aws push` first")) return false;
      throw error;
    }
  }

  /** Returns whether GitHub can release to the stage. */
  async function createStaging() {
    const title = "Staging on AWS";
    const git = (...args: string[]) => read("git", args, folder);
    git("fetch", "--quiet", "origin", "main");
    if (
      git("status", "--porcelain") ||
      git("rev-parse", "HEAD") !== git("rev-parse", "FETCH_HEAD")
    ) {
      stop(
        `The image is built from ${folder}, which isn't what main has. Run there: git switch main && git pull`,
      );
    }
    if (!existsSync(join(folder, "node_modules"))) {
      await must(
        "pnpm",
        ["install", "--frozen-lockfile"],
        folder,
        "The packages can't be installed.",
      );
    }
    const aws = (...args: string[]) => show("pnpm", ["aws", ...args], folder);
    const up = () =>
      aws(
        "up",
        "staging",
        "--github",
        "--cloudfront",
        ...(request.yes ? ["--yes"] : []),
      );
    // A stage can't be planned without an image. The question at the start was also about this one
    if (await hasImage()) {
      report("Image on AWS", "already done", "the registry has one");
    } else {
      console.log("\nThe stage needs an image first. This takes some minutes.");
      if (!(await aws("push", "--yes")).ok) {
        stop("The image isn't in the registry.");
      }
      report("Image on AWS", "done", "a first one is in the registry");
    }
    const stage = await up();
    if (!stage.ok) stop("The stage isn't ready.");
    // `up` has asked, and this is what it says after a no
    if (saidNo(stage.text)) {
      const why = "you didn't say yes. The registry and its image stay";
      report(title, "skipped", why);
      return false;
    }
    if (!(await aws("github", "staging")).ok) {
      stop("GitHub can't release to the stage.");
    }
    report(title, "done", "the next merge is released by Deploy staging");
    return true;
  }
}

/** Stops when AWS isn't ready for this project. Only --aws gets here, and it changes nothing. */
async function checkAws({ repo, slug }: Request) {
  const wanted = process.env.AWS_ACCOUNT_ID;
  if (!wanted) {
    stop("--aws needs AWS_ACCOUNT_ID, and AWS_PROFILE, in your shell.");
  }
  const load = () =>
    Promise.all([
      import("@aws-sdk/client-sts"),
      import("@aws-sdk/client-cloudformation"),
    ]);
  const [sts, cloudFormation] = await load().catch(() =>
    stop("Run `pnpm install` here first. --aws needs it."),
  );
  const region = "eu-central-1";
  const { Account } = await new sts.STSClient({ region })
    .send(new sts.GetCallerIdentityCommand({}))
    .catch((error) => {
      const [reason = ""] = String(error).split("\n");
      return stop(`You are not signed in to AWS. ${reason}`);
    });
  if (Account !== wanted) {
    stop("AWS_PROFILE signs in to another account than AWS_ACCOUNT_ID.");
  }
  const { Stacks } = await new cloudFormation.CloudFormationClient({ region })
    .send(
      new cloudFormation.DescribeStacksCommand({
        StackName: `${slug}-stage-staging`,
      }),
    )
    .catch((error) => {
      if (String(error).includes("does not exist")) return { Stacks: [] };
      throw error;
    });
  const [stack] = Stacks ?? [];
  // A question that nobody answered leaves one with nothing in it
  if (!stack || stack.StackStatus === "REVIEW_IN_PROGRESS") return;
  const other = otherStaging(
    stack.Parameters?.find((p) => p.ParameterKey === "GitHubSubject")
      ?.ParameterValue,
    repo,
  );
  if (other) stop(other);
}

async function confirm(question: string) {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const answer = await Promise.race([
    prompt.question(`${question} Type yes: `),
    // Without a terminal nobody can answer
    new Promise<string>((done) => prompt.once("close", () => done(""))),
  ]);
  prompt.close();
  return answer.trim() === "yes";
}

try {
  await main();
} catch (error) {
  if (steps.length > 0) {
    console.error(`\nWhat happened:\n\n${steps.join("\n")}`);
  }
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`\nStopped: ${reason}`);
  if (steps.length > 0) {
    console.error("Then run the same command again: it goes on from here.");
  }
  process.exit(1);
}
