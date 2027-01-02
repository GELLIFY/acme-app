/**
 * From nothing to a repository ready to work in. Run it from a clone of the template:
 *
 *   pnpm new:project GELLIFY/my-product "My Product" @GELLIFY/my-team "What it does and who uses it."
 *
 * It looks at what is there before each step, so running it again changes only what is missing. It works in
 * a fresh clone that it deletes at the end, and never changes one that a person has. What it decides is in scripts/lib/new-project.ts, and what it leaves to a person in docs/new-project.md.
 *
 * To try a change to the template before it is on main, push its branch and set TEMPLATE_BRANCH=<branch>:
 * the new project then starts with the files of that branch.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

import { ownerWarning } from "./lib/init-project";
import {
  adaptRules,
  brokenStaging,
  allowsGateGuard,
  ciState,
  differences,
  type Found,
  gatePolicy,
  hasPlugin,
  hasPreviews,
  isAddressOf,
  isStageConnected,
  knowsWorkflows,
  labelsToCreate,
  missingRules,
  nameRefusal,
  parseRequest,
  otherRegistry,
  ownsCode,
  otherStaging,
  planRefusal,
  registryTag,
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
async function show(
  program: string,
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
) {
  console.log(`\n$ ${[program, ...args].join(" ")}`);
  const child = spawn(program, args, {
    cwd,
    env: { ...process.env, ...env },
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

/** Folders to delete at the end, also after Ctrl-C. */
const temporary: string[] = [];
process.on("exit", () => {
  for (const path of temporary) {
    try {
      rmSync(path, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      console.error(`Delete this folder yourself: ${path}`);
    }
  }
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => process.exit(130));
}

const root = resolve(import.meta.dir, "..");
const packageName = (json: string) =>
  (JSON.parse(json) as { name?: string }).name ?? "";

async function main() {
  const began = Date.now();
  let work: string | undefined;
  const parsed = parseRequest(process.argv.slice(2));
  if (typeof parsed === "string") return stop(`${parsed}\n\n${usage}`);
  const request = parsed;
  const { repo, slug, owner } = request;
  const [account = "", name = ""] = repo.split("/");
  const refusal = nameRefusal(slug);
  if (refusal) stop(refusal);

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
  const identity = ["user.name", "user.email"].map((key) => {
    const value = spawnSync("git", ["config", key]).stdout.toString().trim();
    if (!value) stop(`Tell git who you are: git config --global ${key} "…"`);
    return [key, value] as const;
  });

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
      get<{
        full_name: string;
        private: boolean;
        template_repository?: { full_name: string };
      }>(`repos/${repo}`),
    );
    if (!found) return undefined;
    // After a rename GitHub answers with the repository under its new name
    if (found.full_name.toLowerCase() !== repo.toLowerCase()) {
      stop(`${repo} is now ${found.full_name}. Use that name.`);
    }
    if (request.isPublic && found.private) {
      stop(
        `${repo} is there and private, and this command doesn't change that. Leave out --public, or make it public on GitHub first.`,
      );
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
  const aws = request.aws ? await checkAws(request) : undefined;
  const branchToTry = state === "named" ? "" : process.env.TEMPLATE_BRANCH;

  // ---- The question ----

  const visibility = request.isPublic ? "public" : "private";
  console.log(`${repo}, from ${template.repo}:

  GitHub   ${
    state === "missing"
      ? `create it, ${visibility}`
      : "it is there, and comes from the template: do only what is missing"
  }${
    branchToTry
      ? `
  Files    of the branch ${branchToTry} of the template, because TEMPLATE_BRANCH is set`
      : ""
  }
  Clone    ${folder}${isCloned ? ", which is there and stays as it is" : ""}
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
  AWS      with the profile ${process.env.AWS_PROFILE ?? "of your shell"}: put a first image in the registry ${aws?.registry},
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
    const lacks = differences(
      {
        codeOwners: find(() => readMain(".github/CODEOWNERS")),
        agents: find(() => readMain("AGENTS.md")),
      },
      request,
    );
    report(
      "Name",
      "already done",
      lacks.length > 0
        ? `main has the name ${slug}, but not ${lacks.join(" and ")}. Nothing was changed`
        : `main has the name ${slug}`,
    );
  } else {
    await giveName();
    report("Name", "done", `${slug}, with green checks, pushed to main`);
  }

  if (!isCloned) {
    gh("repo", "clone", repo, folder, "--", "--quiet");
    await install(folder);
    report("Clone", "done", folder);
  } else {
    const why = named ? "" : ". It is as it was: get the name with git pull";
    report("Clone", "already done", folder + why);
  }
  // As Claude writes it down, for the plugin
  folder = realpathSync(folder);

  // ---- What GitHub does with it ----

  // Right after a push GitHub may still answer with the commit before
  const head = named
    ? gh("api", `repos/${repo}/commits/main`, "--jq", ".sha")
    : read("git", ["rev-parse", "HEAD"], await workplace());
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
  } else if (staging && aws?.isStageThere) {
    report("Staging on AWS", "already done", "GitHub can release to it");
  } else {
    staging = await createStaging();
  }

  // ---- What is left ----

  // From main, because the clone of a person can be older
  const onMain = (path: string) => {
    try {
      return readMain(path);
    } catch {
      // All is done by now, so a question that fails must not fail the run
      return undefined;
    }
  };
  const modules = join(folder, "node_modules");
  const sender = "src/server/services/email-service.ts";
  const left = whatIsLeft(request, {
    folder,
    template: root,
    // {owner} and {repo} come from the folder
    // Somebody who doesn't own this code needs no access
    ownerWarning: ownsCode(onMain(".github/CODEOWNERS") ?? "", owner)
      ? ownerWarning(owner, (args) => read("gh", args, folder))
      : undefined,
    gatePolicyMissing,
    pluginMissing: !hasClaudePlugin(),
    // pnpm writes this file last, so an install that stopped has none
    packagesMissing: !(
      existsSync(modules) &&
      readdirSync(modules).some((f) => f.startsWith(".pnpm-workspace-state"))
    ),
    envMissing: !existsSync(join(folder, ".env")),
    senderUnchanged:
      onMain(sender)?.includes(`noreply@${slug}.gellify.dev`) ?? false,
    guideThere: onMain("docs/new-project.md") !== undefined,
    staging: !staging
      ? "none"
      : // GitHub keeps the releases of a stage that was deleted, and this one is new
        (!aws || aws.isStageThere) &&
          get<unknown[]>(`repos/${repo}/deployments?environment=staging`).length
        ? "released"
        : "empty",
    emailKeyThere: staging && aws !== undefined && (await aws.hasEmailKey()),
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

  async function install(path: string) {
    const args = ["install", "--frozen-lockfile"];
    await must("pnpm", args, path, "The packages can't be installed.");
  }

  /**
   * A fresh clone of main, with its packages. What a person has in theirs must not end up on main or in
   * the image, and what a stopped run left must not either.
   */
  async function workplace() {
    if (work) return work;
    // Next to the clone, because git can have other settings in other places
    mkdirSync(dirname(folder), { recursive: true });
    const path = mkdtempSync(join(dirname(folder), `${name}-in-progress-`));
    temporary.push(path);
    gh("repo", "clone", repo, path, "--", "--quiet");
    for (const [key, value] of identity) {
      // The settings can depend on the folder. Without any here, those of the first check
      const here = spawnSync("git", ["config", key], { cwd: path });
      if (here.status !== 0) read("git", ["config", key, value], path);
    }
    work = path;
    return path;
  }

  /** Gives main its name, when the checks pass. */
  async function giveName() {
    const path = await workplace();
    const git = (...args: string[]) => read("git", args, path);
    if (branchToTry) {
      // After the dashes nothing is an option
      git("fetch", "--quiet", "--", here.url, branchToTry);
      git("read-tree", "-u", "--reset", "FETCH_HEAD");
      if (git("status", "--porcelain")) {
        git("commit", "--quiet", "--message", `chore: try ${branchToTry}`);
      }
    }
    await install(path);
    await must(
      "pnpm",
      ["init:project", request.name, owner, request.description],
      path,
      "The project has no name yet.",
    );
    await must(
      "pnpm",
      ["check"],
      path,
      "The checks fail with this name, so nothing was pushed.",
    );
    git("add", "--all");
    const message = `chore: start ${request.name} from the template`;
    git("commit", "--quiet", "--message", message);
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
    const json = find(() => readMain(".github/rulesets/main.json"));
    if (!json) {
      report(title, "skipped", "main has no .github/rulesets/main.json");
      return;
    }
    const file = JSON.parse(json) as Ruleset;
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
        const [reason = ""] = String(error).split("\n");
        report(title, "done", `a pull request and its checks${without}`);
        report(
          "Merge queue",
          "refused",
          `GitHub took the rules only without it (${reason}). A person merges, see docs/agents/landing.md`,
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

  /** Returns whether GitHub can release to the stage. */
  async function createStaging() {
    const title = "Staging on AWS";
    // Only a run that gave the name has the packages already
    const isNew = !work;
    const path = await workplace();
    if (isNew) await install(path);
    // The code of the project, which knows the names it uses on AWS
    const load = (file: string) => import(join(path, "scripts/aws", file));
    const { project } = (await load(
      "shared.ts",
    )) as typeof import("./aws/shared");
    // Whose the names on AWS are was looked up for this one
    if (project !== slug) {
      stop(
        `The project is called ${project} on AWS, in scripts/aws/shared.ts, and not ${slug}.`,
      );
    }
    const { newestImage } = (await load(
      "images.ts",
    )) as typeof import("./aws/images");
    const hasImage = await newestImage().then(
      () => true,
      (error) => {
        if (String(error).includes("Run `pnpm aws push` first")) return false;
        throw error;
      },
    );
    const aws = (args: string[], env = {}) =>
      show("pnpm", ["aws", ...args], path, env);
    // A stage can't be planned without an image. The question at the start was also about this one
    if (hasImage) {
      report("Image on AWS", "already done", "the registry has one");
    } else {
      console.log("\nThe stage needs an image first. This takes some minutes.");
      // So that a later run knows whose the registry is, if this one stops before the stage is there
      const tags = [process.env.STAGE_TAGS, `${registryTag}=${repo}`];
      const env = { STAGE_TAGS: tags.filter(Boolean).join(",") };
      if (!(await aws(["push", "--yes"], env)).ok) {
        stop("The image isn't in the registry.");
      }
      report("Image on AWS", "done", "a first one is in the registry");
    }
    const answer = request.yes ? ["--yes"] : [];
    const stage = await aws([
      "up",
      "staging",
      "--github",
      "--cloudfront",
      ...answer,
    ]);
    if (!stage.ok) stop("The stage isn't ready.");
    // `up` has asked, and this is what it says after a no
    if (saidNo(stage.text)) {
      const why = "you didn't say yes. The registry and its image stay";
      report(title, "skipped", why);
      return false;
    }
    if (!(await aws(["github", "staging"])).ok) {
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
      import("@aws-sdk/client-ecr"),
      import("@aws-sdk/client-ssm"),
    ]);
  const [sts, cloudFormation, ecr, ssm] = await load().catch(() =>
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
  const stacks = new cloudFormation.CloudFormationClient({ region });
  const findStack = async (StackName: string) => {
    const command = new cloudFormation.DescribeStacksCommand({ StackName });
    const { Stacks } = await stacks.send(command).catch((error) => {
      if (String(error).includes("does not exist")) return { Stacks: [] };
      throw error;
    });
    // A question that nobody answered leaves one with nothing in it
    return Stacks?.find((s) => s.StackStatus !== "REVIEW_IN_PROGRESS");
  };

  const stageName = `${slug}-stage-staging`;
  const registry = process.env.STAGE_REGISTRY || `${slug}-images`;
  const stage = await findStack(stageName);
  if (stage) {
    const trusted = stage.Parameters?.find(
      (p) => p.ParameterKey === "GitHubSubject",
    )?.ParameterValue;
    const other = otherStaging(trusted, repo);
    if (trusted && other) stop(other);
    // Before the advice to run `up`, which refuses a stack like this
    const broken = brokenStaging(stageName, stage.StackStatus ?? "");
    if (broken) stop(broken);
    if (other) stop(other);
  } else {
    // The registry of a stage that is ours is ours too
    const exists = await new ecr.ECRClient({ region })
      .send(
        new ecr.DescribeRepositoriesCommand({ repositoryNames: [registry] }),
      )
      .then(
        () => true,
        (error) => {
          if (error instanceof ecr.RepositoryNotFoundException) return false;
          throw error;
        },
      );
    const stack = await findStack(registry);
    const there = { tags: stack?.Tags, exists: exists || stack !== undefined };
    const other = otherRegistry(there, repo);
    if (other) stop(other);
  }

  return {
    registry,
    isStageThere: stage !== undefined,
    /** Only for the list at the end, so a question that fails must not fail the run. */
    hasEmailKey: () =>
      new ssm.SSMClient({ region })
        .send(
          new ssm.GetParameterCommand({
            Name: `/${stageName}/RESEND_API_KEY`,
          }),
        )
        .then(
          () => true,
          () => false,
        ),
  };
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
