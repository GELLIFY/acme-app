import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import {
  adaptRules,
  brokenStaging,
  allowsGateGuard,
  ciState,
  command,
  differences,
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
  otherStaging,
  planRefusal,
  repositoryState,
  type Request,
  type Ruleset,
  registryTag,
  saidNo,
  whatIsLeft,
  type Workflow,
  workflowsToTurnOff,
} from "./new-project";

const args = ["org/shop", "My Shop", "@org/team", "Sells things."];
const request = parseRequest(args) as Request;
const ruleset = JSON.parse(
  readFileSync(".github/rulesets/main.json", "utf8"),
) as Ruleset;
const required = ({ rules }: Ruleset) =>
  rules.flatMap((rule) =>
    (rule.parameters?.required_status_checks ?? []).map((c) => c.context),
  );
const types = ({ rules }: Ruleset) => rules.map(({ type }) => type);

describe("parseRequest", () => {
  it("is private, asks, and leaves AWS alone unless told otherwise", () => {
    expect(request).toEqual({
      repo: "org/shop",
      name: "My Shop",
      slug: "my-shop",
      owner: "@org/team",
      description: "Sells things.",
      folder: undefined,
      isPublic: false,
      aws: false,
      yes: false,
    });
    const all = ["--aws", ...args, "--folder", "../x", "--public", "--yes"];
    expect(parseRequest(all)).toMatchObject({
      repo: "org/shop",
      folder: "../x",
      isPublic: true,
      aws: true,
      yes: true,
    });
  });

  it("says what is wrong in the order of its own arguments", () => {
    const wrong = (...words: string[]) => parseRequest(words);
    expect(wrong("shop", "My Shop")).toContain("owner/name");
    expect(wrong("org/shop")).toStartWith("Give the product name");
    expect(wrong("org/shop", "My Shop")).toStartWith("Give the code owner");
    expect(wrong("org/shop", "My Shop", "@me")).toStartWith(
      "Give one sentence",
    );
    expect(wrong(...args, "--puplic")).toContain("--puplic");
    expect(wrong(...args, "more")).toContain("quotes");
    expect(wrong(...args, "--folder")).toContain("path");
    expect(wrong(...args, "--folder", "--yes")).toContain("path");
  });
});

it("nameRefusal knows the names that AWS can't take", () => {
  expect(nameRefusal("3d-shop")).toContain("start with a letter");
  for (const slug of ["aws-costs", "awsome", "ssm"]) {
    expect(nameRefusal(slug)).toContain("AWS or SSM");
  }
  expect(nameRefusal("shop-3d")).toBeUndefined();
});

describe("repositoryState", () => {
  const template = { repo: "org/start", packageName: "start" };
  const state = (found: Parameters<typeof repositoryState>[0]) =>
    repositoryState(found, request, template);

  it("goes on only with what this command started", () => {
    expect(state(undefined)).toBe("missing");
    // GitHub still fills it
    expect(state({ template: "org/start" })).toBe("unnamed");
    expect(state({ template: "Org/Start", packageName: "start" })).toBe(
      "unnamed",
    );
    expect(state({ template: "org/start", packageName: "my-shop" })).toBe(
      "named",
    );
  });

  it("stops at a name that somebody else uses", () => {
    for (const found of [
      {},
      { packageName: "my-shop" },
      { template: "org/other", packageName: "my-shop" },
      { template: "org/start", packageName: "bank" },
    ]) {
      expect(state(found)).toEqual({
        stop: expect.stringContaining("org/shop already exists"),
      });
    }
  });
});

it("isAddressOf tells the clone of this repository from any other", () => {
  for (const address of [
    "git@github.com:org/shop.git\n",
    "https://github.com/Org/Shop",
    "ssh://git@github.com/org/shop.git",
  ]) {
    expect(isAddressOf(address, "org/shop")).toBe(true);
  }
  for (const address of ["", "git@github.com:org/shop-2.git", "/x/shop"]) {
    expect(isAddressOf(address, "org/shop")).toBe(false);
  }
});

it("differences names what main has otherwise, and nothing that is gone", () => {
  const main = {
    codeOwners: "# for @org/team\n/src/  @Org/Team @b\n",
    agents: "# AGENTS.md\n\nSells things.\n",
  };
  expect(differences(main, request)).toEqual([]);
  expect(differences({}, request)).toEqual([]);
  const other = { ...request, owner: "@b", description: "Buys." };
  expect(differences(main, other)).toEqual(["this sentence about it"]);
  // A comment owns nothing
  expect(
    differences({ ...main, codeOwners: "# for @org/team\n/src/ @b" }, request),
  ).toEqual(["the code owner @org/team"]);
});

describe("workflows", () => {
  const workflow = (file: string, state = "active"): Workflow => ({
    path: `.github/workflows/${file}`,
    state,
  });
  const fresh = [
    "ci.yml",
    "deploy-preview.yml",
    "deploy-production.yml",
    "deploy-staging.yml",
    "preview-pool.yml",
  ].map((file) => workflow(file));

  it("turns off the three that need AWS, once", () => {
    const off = (list: Workflow[], named = false, connected = false) =>
      workflowsToTurnOff(list, { named, connected });
    expect(off(fresh)).toEqual([
      "deploy-preview.yml",
      "deploy-production.yml",
      "preview-pool.yml",
    ]);
    const half = [
      workflow("deploy-preview.yml", "disabled_manually"),
      workflow("preview-pool.yml"),
    ];
    expect(off(half)).toEqual(["preview-pool.yml"]);
    // Somebody turned them on again
    expect(off(fresh, true)).toEqual([]);
    expect(off(fresh, false, true)).toEqual([]);
  });

  it("waits until GitHub lists them", () => {
    expect(knowsWorkflows(fresh)).toBe(true);
    expect(knowsWorkflows(fresh.slice(0, 4))).toBe(false);
    expect(knowsWorkflows([])).toBe(false);
  });

  it("has previews only while their workflow is on", () => {
    expect(hasPreviews(fresh)).toBe(true);
    expect(
      hasPreviews([workflow("deploy-preview.yml", "disabled_manually")]),
    ).toBe(false);
    expect(hasPreviews([])).toBe(false);
  });
});

it("ciState reads the newest run", () => {
  const run = (status: string, conclusion: string | null = null) => ({
    status,
    conclusion,
    html_url: "",
  });
  const failed = run("completed", "failure");
  expect(ciState([])).toBe("none");
  expect(ciState([run("queued"), failed])).toBe("running");
  expect(ciState([run("completed", "success"), failed])).toBe("green");
  expect(ciState([failed])).toBe("red");
  expect(ciState([run("completed", "cancelled")])).toBe("red");
});

it("creates only the labels that are missing", () => {
  const names = (existing: string[]) =>
    labelsToCreate(existing).map(([name]) => name);
  expect(names(["bug", ""])).toEqual(["preview", "ready-for-dev"]);
  expect(names(["Preview"])).toEqual(["ready-for-dev"]);
  expect(names(["preview", "ready-for-dev"])).toEqual([]);
});

describe("the rules for main", () => {
  it("are the whole file where everything is there", () => {
    expect(adaptRules(ruleset, { previews: true, queue: true })).toEqual(
      ruleset,
    );
  });

  it("lose only the previews' checks while previews are off", () => {
    const adapted = adaptRules(ruleset, { previews: false, queue: true });
    expect(types(adapted)).toEqual(types(ruleset));
    expect(required(ruleset)).toContain("Preview needed");
    expect(required(adapted)).toEqual(
      required(ruleset).filter((name) => !/preview/i.test(name)),
    );
    expect(required(adapted)).toContain("Gate guard");
  });

  it("lose only the queue where GitHub has none", () => {
    const adapted = adaptRules(ruleset, { previews: true, queue: false });
    expect(types(ruleset)).toContain("merge_queue");
    expect(types(adapted)).toEqual(
      types(ruleset).filter((type) => type !== "merge_queue"),
    );
    expect(required(adapted)).toEqual(required(ruleset));
  });

  it("are in place when GitHub has all of them, and say what they lack", () => {
    const has = adaptRules(ruleset, { previews: false, queue: false });
    expect(missingRules(has, has)).toEqual([]);
    expect(missingRules(ruleset, has)).toEqual([]);
    expect(missingRules(has, ruleset)).toEqual([
      "Preview needed",
      "Deploy preview",
      "merge_queue",
    ]);
    expect(missingRules({ ...has, enforcement: "disabled" }, has)).toEqual([
      "it is not active",
    ]);
  });
});

it("planRefusal tells the plan from any other failure", () => {
  const upgrade =
    "Upgrade to GitHub Pro or make this repository public to enable this feature.";
  expect(planRefusal(new Error(`gh: ${upgrade} (HTTP 403)`))).toBe(upgrade);
  for (const message of [
    "gh: Must have admin rights to Repository. (HTTP 403)",
    "gh: Not Found (HTTP 404)",
    "gh: Validation Failed (HTTP 422)",
  ]) {
    expect(planRefusal(new Error(message))).toBeUndefined();
  }
});

it("allowsGateGuard wants both events, for that workflow", () => {
  expect(allowsGateGuard(gatePolicy)).toBe(true);
  expect(allowsGateGuard({ ...gatePolicy, enforcement: "disabled" })).toBe(
    false,
  );
  expect(allowsGateGuard({ ...gatePolicy, conditions: {} })).toBe(false);
  const only = (...allowed_events: string[]) => ({
    ...gatePolicy,
    rules: [{ type: "restrict_action_events", parameters: { allowed_events } }],
  });
  // Without this one the check never answers in the merge queue
  expect(allowsGateGuard(only("pull_request_target"))).toBe(false);
  const file = readFileSync(".github/workflows/gate-guard.yml", "utf8");
  const { on } = Bun.YAML.parse(file) as { on: object };
  expect(allowsGateGuard(only(...Object.keys(on)))).toBe(true);
});

it("isStageConnected needs main alone, and the account", () => {
  const main = { name: "main", type: "branch" };
  expect(isStageConnected([main], ["AWS_ACCOUNT_ID"])).toBe(true);
  expect(isStageConnected([main], [])).toBe(false);
  expect(isStageConnected([], ["AWS_ACCOUNT_ID"])).toBe(false);
  expect(isStageConnected([{ ...main, type: "tag" }], ["AWS_ACCOUNT_ID"])).toBe(
    false,
  );
  expect(
    isStageConnected([main, { ...main, name: "x" }], ["AWS_ACCOUNT_ID"]),
  ).toBe(false);
});

it("hasPlugin looks at this folder only", () => {
  const id = "mattpocock-skills@claude-plugins-official";
  expect(hasPlugin([{ id, scope: "user" }], "/a")).toBe(true);
  const project = { id, scope: "project", projectPath: "/a" };
  expect(hasPlugin([project], "/a")).toBe(true);
  expect(hasPlugin([project], "/b")).toBe(false);
  expect(hasPlugin([{ id: "other", scope: "user" }], "/a")).toBe(false);
});

// The command reads these two answers of `pnpm aws`
it("knows the words of pnpm aws", () => {
  const images = readFileSync("scripts/aws/images.ts", "utf8");
  const stages = readFileSync("scripts/aws/stages.ts", "utf8");
  expect(images).toContain("Run `pnpm aws push` first");
  expect(stages).toContain('confirm("Make these changes?")');
  expect(stages).toContain('console.log("Nothing changed.")');
  // The Enter of the person goes to the terminal, so both are on one line here
  expect(saidNo("Make these changes? Type yes: Nothing changed.\n")).toBe(true);
  expect(saidNo("Make these changes? Type yes:  42 s  Change\n")).toBe(false);
});

it("otherStaging keeps two projects with one product name apart", () => {
  const job = (repo: string) => `repo:${repo}:environment:staging`;
  expect(otherStaging(job("org/shop"), "Org/shop")).toBeUndefined();
  expect(otherStaging(job("org@1/shop@22"), "org/shop")).toBeUndefined();
  expect(otherStaging(job("org/shop-2"), "org/shop")).toContain("org/shop-2");
  expect(otherStaging(undefined, "org/shop")).toContain("--github");
});

it("brokenStaging says what to do, and never to delete data", () => {
  const say = (status: string) => brokenStaging("shop-stage-staging", status);
  for (const whole of [
    "CREATE_COMPLETE",
    "UPDATE_COMPLETE",
    "UPDATE_ROLLBACK_COMPLETE",
  ]) {
    expect(say(whole)).toBeUndefined();
  }
  for (const busy of [
    "CREATE_IN_PROGRESS",
    "DELETE_IN_PROGRESS",
    "UPDATE_COMPLETE_CLEANUP_IN_PROGRESS",
  ]) {
    expect(say(busy)).toContain("Wait until");
  }
  for (const lost of [
    "CREATE_FAILED",
    "ROLLBACK_COMPLETE",
    "ROLLBACK_FAILED",
  ]) {
    expect(say(lost)).toEndWith("--stack-name shop-stage-staging");
  }
  for (const status of [
    "UPDATE_FAILED",
    "UPDATE_ROLLBACK_FAILED",
    "DELETE_FAILED",
  ]) {
    expect(say(status)).toContain("data");
    expect(say(status)).not.toContain("delete-stack");
  }
});

it("otherRegistry wants the tag of this repository", () => {
  const tagged = (Value: string) => [{ Key: registryTag, Value }];
  const why = (tags?: { Key: string; Value: string }[], exists = true) =>
    otherRegistry({ tags, exists }, "org/shop");
  expect(why(undefined, false)).toBeUndefined();
  expect(why(tagged("Org/Shop"))).toBeUndefined();
  expect(why(tagged("org/shop-2"))).toContain("belongs to org/shop-2");
  expect(why([{ Key: "project", Value: "my-shop" }])).toContain("whose it is");
  expect(why()).toContain("whose it is");
});

describe("whatIsLeft", () => {
  const nothing = {
    folder: "/a b/shop",
    template: "/a b/start",
    gatePolicyMissing: false,
    pluginMissing: false,
    envMissing: false,
    senderUnchanged: false,
    guideThere: false,
    staging: "released" as const,
    emailKeyThere: false,
    packagesMissing: false,
  };
  const list = (facts: Partial<Parameters<typeof whatIsLeft>[1]>) =>
    whatIsLeft(request, { ...nothing, ...facts }).map(
      ({ what, how }) => `${what} ${how}`,
    );

  it("names only what is missing", () => {
    expect(list({ staging: "none" })).toHaveLength(1);
    expect(list({ staging: "none", envMissing: true })).toHaveLength(2);
    expect(list({})).toHaveLength(1);
    expect(list({ emailKeyThere: true })).toEqual([]);
    expect(list({ gatePolicyMissing: true })[0]).toContain("Gate guard");
  });

  it("gives commands that can be copied", () => {
    expect(list({ staging: "none" })[0]).toEndWith(
      "cd '/a b/start' && pnpm new:project org/shop 'My Shop' @org/team 'Sells things.' --aws",
    );
    expect(list({ envMissing: true })[0]).toContain("cd '/a b/shop' &&");
    expect(command("it's", "$x")).toBe(`'it'\\''s' '$x'`);
  });
});
