import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { ResourceChange } from "@aws-sdk/client-cloudformation";

import {
  answerFor,
  connectGitHub,
  describeChange,
  gitHubSubject,
} from "./setup";
import { connectStage, gitHubJob } from "./stage-github";

const issuer = "token.actions.githubusercontent.com";
const subject = "repo:acme/app";

type Template = {
  Parameters: Record<string, unknown>;
  Resources: Record<
    string,
    {
      Properties: {
        AssumeRolePolicyDocument: {
          Statement: {
            Effect: string;
            Action: string;
            Condition: Record<string, Record<string, string>>;
          }[];
        };
        Policies: {
          PolicyDocument: {
            Statement: {
              Effect: string;
              Action: string | string[];
              Resource: string | string[];
            }[];
          };
        }[];
      };
    }
  >;
};
const readTemplate = (file: string) =>
  Bun.YAML.parse(readFileSync(file, "utf8")) as Template;
const template = readTemplate("infra/template.yaml");
const stageTemplate = readTemplate("infra/stage.yaml");

/**
 * Whether the role's trust policy accepts a token. Not IAM itself, only its documented rule for
 * StringEquals: every key must be in the token with exactly this value.
 */
function accepts(
  role: string,
  token: Record<string, string>,
  { Resources } = template,
) {
  const statements =
    Resources[role]?.Properties.AssumeRolePolicyDocument.Statement;
  if (statements?.length !== 1) throw new Error(`${role}: expected one rule`);
  const [{ Effect, Action, Condition }] = statements as [
    (typeof statements)[0],
  ];
  expect(Effect).toBe("Allow");
  expect(Action).toBe("sts:AssumeRoleWithWebIdentity");
  expect(Object.keys(Condition)).toEqual(["StringEquals"]);
  return Object.entries(Condition.StringEquals ?? {}).every(
    ([key, value]) =>
      token[key.replace(`${issuer}:`, "")] ===
      value
        .replace("${GitHubSubject}", subject)
        // In the template of a stage it is the whole name of the job
        .replace(/^GitHubSubject$/, `${subject}:environment:staging`),
  );
}

/** What GitHub signs for a job that uses an environment: `sub` never has the branch. */
const token = (environment: string, ref: string) => ({
  aud: "sts.amazonaws.com",
  sub: `${subject}:environment:${environment}`,
  ref,
});

describe("the roles GitHub signs in with", () => {
  it("GitHubPool accepts only main", () => {
    const [role, environment] = ["GitHubPool", "preview-pool"];
    expect(accepts(role, token(environment, "refs/heads/main"))).toBe(true);

    for (const ref of [
      "refs/heads/feature",
      "refs/heads/main-2",
      "refs/tags/main",
      "refs/pull/1/merge",
      "refs/heads/gh-readonly-queue/main/pr-1-abc",
    ]) {
      expect(accepts(role, token(environment, ref))).toBe(false);
    }
    const { ref: _, ...withoutRef } = token(environment, "");
    expect(accepts(role, withoutRef)).toBe(false);
    expect(accepts(role, token("preview", "refs/heads/main"))).toBe(false);
  });

  it.each([
    ["GitHubPool", "preview-pool", "refs/heads/main"],
    ["GitHubPreview", "preview", "refs/pull/1/merge"],
  ])("%s accepts only tokens made for AWS", (role, environment, ref) => {
    const aud = "https://github.com/acme";
    expect(accepts(role, { ...token(environment, ref), aud })).toBe(false);
  });

  it("GitHubPreview accepts pull requests, and only its own environment", () => {
    const ref = "refs/pull/1/merge";
    expect(accepts("GitHubPreview", token("preview", ref))).toBe(true);
    expect(accepts("GitHubPreview", token("production", ref))).toBe(false);
  });
});

// Every part written here, so that a stage can't end up in this stack, where a change to the previews
// could touch it
it("the stack of the previews has only what they share", () => {
  expect(Object.keys(template.Resources).sort()).toEqual([
    "Edge",
    "FilesAccess",
    "GitHubPool",
    "GitHubPreview",
    "PreviewAppRole",
    "PreviewFiles",
    "PreviewFilesPolicy",
    "PreviewPageHeaders",
  ]);
});

describe("the role GitHub releases to a stage with", () => {
  const role = stageTemplate.Resources.GitHub;

  it("accepts only main, in the environment of the stage", () => {
    const given = (claims: Record<string, string>) =>
      accepts("GitHub", claims, stageTemplate);
    const main = token("staging", "refs/heads/main");
    expect(given(main)).toBe(true);
    for (const ref of ["refs/heads/a", "refs/tags/main", "refs/pull/1/merge"]) {
      expect(given({ ...main, ref })).toBe(false);
    }
    const { ref: _, ...withoutRef } = main;
    expect(given(withoutRef)).toBe(false);
    expect(given(token("production", "refs/heads/main"))).toBe(false);
    expect(given({ ...main, aud: "https://github.com/acme" })).toBe(false);
  });

  it("is there only when asked for", () => {
    expect(role).toMatchObject({ Condition: "HasGitHub" });
    expect(stageTemplate).toMatchObject({
      Parameters: { GitHubSubject: { Default: "" } },
      Conditions: { HasGitHub: [["GitHubSubject", ""]] },
    });
  });

  // All of it, so that a new right has to be written here too
  it("can push to the registry and release to its own stage, and nothing else", () => {
    const rights = role?.Properties.Policies.flatMap(({ PolicyDocument }) =>
      PolicyDocument.Statement.flatMap(({ Effect, Action, Resource }) => {
        expect(Effect).toBe("Allow");
        const where = [Resource].flat().join(" ");
        return [Action].flat().map((action) => `${action} ${where}`);
      }),
    );
    const arn = (service: string) =>
      `arn:\${AWS::Partition}:${service}:\${AWS::Region}:\${AWS::AccountId}`;
    const registry = `${arn("ecr")}:repository/\${Registry}`;
    const app = "App.Arn ${App.Arn}:*";
    const settings = `${arn("ssm")}:parameter/\${AWS::StackName}`;
    expect(rights?.sort()).toEqual(
      [
        "cloudformation:DescribeStacks AWS::StackId",
        "ecr:GetAuthorizationToken *",
        `ecr:BatchCheckLayerAvailability ${registry}`,
        `ecr:BatchGetImage ${registry}`,
        `ecr:CompleteLayerUpload ${registry}`,
        `ecr:DescribeImages ${registry}`,
        `ecr:GetDownloadUrlForLayer ${registry}`,
        `ecr:InitiateLayerUpload ${registry}`,
        `ecr:PutImage ${registry}`,
        `ecr:UploadLayerPart ${registry}`,
        `lambda:GetAlias ${app}`,
        `lambda:GetFunction ${app}`,
        `lambda:GetFunctionConfiguration ${app}`,
        `lambda:InvokeFunction ${app}`,
        `lambda:PublishVersion ${app}`,
        `lambda:UpdateAlias ${app}`,
        `lambda:UpdateFunctionCode ${app}`,
        `lambda:UpdateFunctionConfiguration ${app}`,
        `ssm:GetParametersByPath ${settings} ${settings}/*`,
        `rds-db:connect ${arn("rds-db")}:dbuser:\${Database.DBClusterResourceId}/app`,
      ].sort(),
    );
  });

  // A promotion gets the digest from a job with the source's own role. Reading the function of another
  // stage would also show that stage's secrets
  it("has nothing that names another stage, so a promotion needs no new right", () => {
    expect(Object.keys(stageTemplate.Parameters).sort()).toEqual([
      "Boundary",
      "GitHubSubject",
      "Image",
      "OriginSecret",
      "Protected",
      "Registry",
    ]);
    const { Statement } = role!.Properties.Policies[0]!.PolicyDocument;
    const everywhere = Statement.filter(({ Resource }) => Resource === "*");
    expect(everywhere.map(({ Action }) => Action)).toEqual([
      "ecr:GetAuthorizationToken",
    ]);
  });
});

type Call = (args: string[], input?: unknown) => string;

/** Answers like `gh`, with environments that keep their rules. `answer` can replace an answer. */
function fakeGitHub(prefix = "", answer?: (call: string) => string | void) {
  const changes: string[] = [];
  const rules: Record<string, { id: number; name: string; type: string }[]> = {
    // A tag called main is not the branch
    "preview-pool": [
      { id: 6, name: "main", type: "tag" },
      { id: 7, name: "old", type: "branch" },
    ],
  };
  // What the last PUT asked for
  const limits: Record<string, unknown> = {};
  const run: Call = (args, input) => {
    const call = args.join(" ");
    const replaced = answer?.(call);
    if (typeof replaced === "string") return replaced;
    if (call.startsWith("repo view")) return "acme/app";
    if (call.includes("oidc/customization/sub --jq")) return prefix;

    if (/^(secret|variable) set/.test(call)) {
      changes.push(call);
      return "";
    }

    const [, name = "", policy] =
      /environments\/([\w-]+)(?:\/deployment-branch-policies\/?(\d*))?/.exec(
        call,
      ) ?? [];
    const list = (rules[name] ??= []);
    if (call.startsWith("api repos/")) {
      return JSON.stringify(
        policy === undefined
          ? { deployment_branch_policy: null, ...(limits[name] as object) }
          : { branch_policies: list },
      );
    }
    changes.push(call);
    if (call.startsWith("api -X PUT")) limits[name] = input;
    if (call.startsWith("api -X POST")) {
      list.push({ id: 8, ...(input as { name: string; type: string }) });
    }
    if (call.startsWith("api -X DELETE")) {
      rules[name] = list.filter(({ id }) => id !== Number(policy));
    }
    return "";
  };
  return { run, changes, rules, limits };
}

describe("connectGitHub", () => {
  const secret = "secret set AWS_ACCOUNT_ID --repo acme/app --body 123";
  const list = "environments/preview-pool/deployment-branch-policies";

  // Whatever the plan is: GitHub doesn't say "no" in advance, so the script always tries
  it("limits the environments of the previews and no other, then saves the account", async () => {
    const { run, changes, rules, limits } = fakeGitHub();
    await connectGitHub("123", run);
    const names = Object.fromEntries(
      Object.entries(rules).map(([key, kept]) => [
        key,
        kept.map((r) => `${r.type} ${r.name}`),
      ]),
    );
    expect(names).toEqual({
      preview: ["branch refs/pull/*/merge"],
      "preview-pool": ["branch main"],
    });
    const onlyTheList = {
      deployment_branch_policy: {
        protected_branches: false,
        custom_branch_policies: true,
      },
    };
    expect(limits).toEqual({
      preview: onlyTheList,
      "preview-pool": onlyTheList,
    });
    // Never an empty list on the way, which would let every branch in
    const onPool = changes.filter((call) => call.includes(list));
    expect(onPool[0]).toContain("-X POST");
    expect(changes).toContain(`api -X DELETE repos/acme/app/${list}/7`);
    expect(changes.at(-1)).toBe(secret);
  });

  it("can run again without changing the rules", async () => {
    const { run, changes } = fakeGitHub();
    await connectGitHub("123", run);
    const first = changes.length;
    await connectGitHub("123", run);
    expect(changes.slice(first).join("\n")).not.toMatch(/POST|DELETE/);
  });

  const refuse = () => {
    throw new Error("gh api failed: Upgrade to GitHub Pro (HTTP 403)");
  };
  it.each<[string, (call: string) => string | void, string]>([
    [
      "refuses the environment",
      (call) => (call.startsWith("api -X PUT") ? refuse() : undefined),
      "Upgrade to GitHub Pro",
    ],
    [
      "refuses the rule",
      (call) => (call.startsWith("api -X POST") ? refuse() : undefined),
      "Upgrade to GitHub Pro",
    ],
    [
      "refuses to show the rules",
      (call) => (call === `api repos/acme/app/${list}` ? refuse() : undefined),
      "Upgrade to GitHub Pro",
    ],
    [
      "accepts the rule and keeps none",
      (call) =>
        call.endsWith("preview/deployment-branch-policies")
          ? '{"branch_policies":[]}'
          : undefined,
      "It has: none",
    ],
    [
      "keeps another rule too",
      (call) => (call.startsWith("api -X DELETE") ? "" : undefined),
      "It has: tag main, branch old, branch main",
    ],
  ])("stops when GitHub %s", async (_, answer, reason) => {
    const { run, changes } = fakeGitHub("", answer);
    const error = await connectGitHub("123", run).catch((e: Error) => e);
    expect(String(error)).toContain(reason);
    expect(String(error)).toContain("the condition on `ref` in its role");
    expect(changes).not.toContain(secret);
  });

  it("keeps the old rules when GitHub accepts the new one without keeping it", async () => {
    const { run, changes, rules } = fakeGitHub("", (call) =>
      call.startsWith("api -X POST") ? "" : undefined,
    );
    const before = structuredClone(rules["preview-pool"]);
    const error = await connectGitHub("123", run).catch((e: Error) => e);
    expect(String(error)).toContain("It has: tag main, branch old");
    expect(rules["preview-pool"]).toEqual(before);
    expect(changes.join("\n")).not.toContain("DELETE");
    expect(changes).not.toContain(secret);
  });

  it.each([
    ["name", { id: 9, name: "release", type: "branch" }],
    ["type", { id: 9, name: "main", type: "tag" }],
  ])("stops when the only rule left has the wrong %s", async (_, wrong) => {
    let deleted = false;
    const { run, changes } = fakeGitHub("", (call) => {
      if (call.startsWith("api -X DELETE")) deleted = true;
      return deleted && call === `api repos/acme/app/${list}`
        ? JSON.stringify({ branch_policies: [wrong] })
        : undefined;
    });
    const error = await connectGitHub("123", run).catch((e: Error) => e);
    expect(String(error)).toContain(`It has: ${wrong.type} ${wrong.name}`);
    expect(changes).not.toContain(secret);
  });

  const main = { id: 8, name: "main", type: "branch" };
  const old = { id: 7, name: "old", type: "branch" };
  const on = { custom_branch_policies: true };
  const off = { custom_branch_policies: false };
  const onlyTheLimit = "GitHub kept the rule but not the limit";
  const notOnlyTheRule = "GitHub didn't keep only this rule. It has: ";
  it.each([
    ["no rule", on, [], `${notOnlyTheRule}none`],
    ["the rule without the limit", off, [main], onlyTheLimit],
    ["the rule without any policy", null, [main], onlyTheLimit],
    ["no rule and no limit", off, [], `${notOnlyTheRule}none`],
    [
      "another rule too and no limit",
      off,
      [main, old],
      `${notOnlyTheRule}branch main, branch old`,
    ],
  ])(
    "stops when GitHub shows %s at the end",
    async (_, limit, left, reason) => {
      // Only the last check reads the environment itself, just before its rules
      let last = false;
      const { run, changes } = fakeGitHub("", (call) => {
        if (call === "api repos/acme/app/environments/preview-pool") {
          last = true;
          return JSON.stringify({ deployment_branch_policy: limit });
        }
        return last && call === `api repos/acme/app/${list}`
          ? JSON.stringify({ branch_policies: left })
          : undefined;
      });
      const error = await connectGitHub("123", run).catch((e: Error) => e);
      expect(String(error)).toContain(`NOT limited to main. ${reason}`);
      expect(changes).not.toContain(secret);
    },
  );

  it.each(["preview", "preview-pool"])(
    "limits the other environment when GitHub refuses %s, and names only that one",
    async (refused) => {
      const { run, changes, rules } = fakeGitHub("", (call) =>
        call === `api -X PUT repos/acme/app/environments/${refused} --input -`
          ? refuse()
          : undefined,
      );
      const error = await connectGitHub("123", run).catch((e: Error) => e);
      const names = ["preview", "preview-pool"];
      expect(
        names.filter((name) => String(error).includes(`${name}: NOT limited`)),
      ).toEqual([refused]);
      for (const name of names.filter((other) => other !== refused)) {
        expect(rules[name]).toHaveLength(1);
      }
      expect(changes).not.toContain(secret);
    },
  );
});

describe("connectStage", () => {
  const job = "repo:acme/app:environment:staging";
  const trusts = (given?: string) => async () => given;
  const others = /environments\/(production|preview|preview-pool)\b/;

  it("limits the environment of the stage and no other, then saves the account there", async () => {
    const { run, changes, rules } = fakeGitHub("repo:acme/app");
    const before = structuredClone(rules["preview-pool"]);
    await connectStage("123", "staging", { run, trusted: trusts(job) });
    expect(rules.staging).toMatchObject([{ name: "main", type: "branch" }]);
    expect(rules["preview-pool"]).toEqual(before);
    expect(changes.filter((call) => others.test(call))).toEqual([]);
    expect(changes.join("\n")).not.toContain("variable set");
    expect(changes.at(-1)).toBe(
      "secret set AWS_ACCOUNT_ID --repo acme/app --env staging --body 123",
    );
  });

  it("stops when GitHub doesn't show the rule", async () => {
    const { run, changes } = fakeGitHub("repo:acme/app", (call) =>
      call.endsWith("staging/deployment-branch-policies")
        ? '{"branch_policies":[]}'
        : undefined,
    );
    const options = { run, trusted: trusts(job) };
    await expect(connectStage("123", "staging", options)).rejects.toThrow(
      "staging: NOT limited to main. GitHub didn't keep only this rule. It has: none",
    );
    expect(changes.join()).not.toContain("secret set");
  });

  it.each([
    ["no role", undefined, "has no role for GitHub"],
    ["an empty one", "", "has no role for GitHub"],
    ["one for another repo", "repo:acme/old:environment:staging", "trusts"],
  ])("changes nothing when the stage has %s", async (_, given, reason) => {
    const { run, changes } = fakeGitHub("repo:acme/app");
    const options = { run, trusted: trusts(given) };
    const error = await connectStage("123", "staging", options).catch(String);
    expect(error).toContain(reason);
    expect(error).toContain("pnpm aws up staging --github");
    expect(changes).toEqual([]);
  });

  const production = "repo:acme/app:environment:production";

  it("lets a stage called production use the environment of that name, and says at the end that it is there", async () => {
    const { run, changes, rules } = fakeGitHub("repo:acme/app");
    expect(gitHubJob("production", run)).toBe(production);
    const options = { run, trusted: trusts(production) };
    await connectStage("123", "production", options);
    expect(rules.production).toMatchObject([{ name: "main", type: "branch" }]);
    expect(changes.join("\n")).not.toMatch(/environments\/preview/);
    expect(changes.slice(-2)).toEqual([
      "secret set AWS_ACCOUNT_ID --repo acme/app --env production --body 123",
      "variable set PRODUCTION_STAGE --repo acme/app --body true",
    ]);
  });

  it("doesn't say that production is there when GitHub didn't keep the rule", async () => {
    const { run, changes } = fakeGitHub("repo:acme/app", (call) =>
      call.startsWith("api -X POST") ? "" : undefined,
    );
    const options = { run, trusted: trusts(production) };
    await expect(connectStage("123", "production", options)).rejects.toThrow(
      "production: NOT limited to main",
    );
    expect(changes.join("\n")).not.toContain("variable set");
  });

  it.each(["preview", "preview-pool"])(
    "refuses %s, which has an environment already",
    async (stage) => {
      const { run, changes } = fakeGitHub("repo:acme/app");
      const trusted = trusts(`repo:acme/app:environment:${stage}`);
      expect(() => gitHubJob(stage, run)).toThrow("infra/template.yaml");
      await expect(
        connectStage("123", stage, { run, trusted }),
      ).rejects.toThrow("infra/template.yaml");
      expect(changes).toEqual([]);
    },
  );
});

describe("gitHubSubject", () => {
  const given = (prefix: string) => fakeGitHub(prefix).run;

  it.each(["repo:acme/app", "repo:acme@1/app@2"])("accepts %s", (name) => {
    expect(gitHubSubject(undefined, given(name))).toBe(name);
    expect(gitHubSubject(name, given("repo:other/x"))).toBe(name);
  });

  it.each([
    "",
    "repo:other/x",
    "repo:acme/app2",
    "repo:acme/*",
    "repo:acme@/app",
    "repo:acme@x/app",
    "repo:acme/app:environment:production",
    "repository_owner:acme",
    "repository_id:2",
    "xrepo:acme/app",
  ])("refuses %p", (name) => {
    expect(() => gitHubSubject(undefined, given(name))).toThrow(
      "GitHub gave this name",
    );
    expect(() => gitHubSubject(name, given("repo:acme/app"))).toThrow(
      "It comes from GITHUB_SUBJECT",
    );
  });
});

describe("answerFor", () => {
  const plan = (change: ResourceChange) => [
    { ResourceChange: { Action: "Add" as const } },
    { ResourceChange: change },
  ];

  it("takes --yes only when nothing is deleted", () => {
    for (const harmless of [
      { Action: "Add" },
      { Action: "Modify", Replacement: "False" },
    ] satisfies ResourceChange[]) {
      expect(answerFor(plan(harmless), "app", true)).toBeUndefined();
      expect(answerFor(plan(harmless), "app", false)).toBe("yes");
    }
    for (const deletes of [
      { Action: "Remove", PolicyAction: "Delete" },
      { Action: "Remove", PolicyAction: "Retain" },
      { Action: "Modify", Replacement: "True" },
      { Action: "Modify", Replacement: "Conditional" },
    ] satisfies ResourceChange[]) {
      expect(answerFor(plan(deletes), "app", true)).toBe("app");
      expect(answerFor(plan(deletes), "app", false)).toBe("app");
    }
  });
});

describe("describeChange", () => {
  const removed = (PolicyAction: "Delete" | "Retain") =>
    describeChange({
      Action: "Remove",
      LogicalResourceId: "Logs",
      ResourceType: "AWS::Logs::LogGroup",
      PolicyAction,
    });
  const change = (Replacement?: "True" | "False" | "Conditional") =>
    describeChange({
      Action: "Modify",
      LogicalResourceId: "Database",
      ResourceType: "AWS::DSQL::Cluster",
      Replacement,
    });

  it("marks everything that AWS replaces or may replace", () => {
    const line = "Modify  Database  AWS::DSQL::Cluster";
    expect(change("False")).toBe(line);
    // A new or deleted part has no value
    expect(change()).toBe(line);
    expect(change("True")).toBe(`${line}  REPLACED`);
    expect(change("Conditional")).toBe(`${line}  MAY BE REPLACED`);
  });

  it("tells what AWS deletes from what it only lets go of", () => {
    const line = "Remove  Logs  AWS::Logs::LogGroup";
    expect(removed("Delete")).toBe(line);
    expect(removed("Retain")).toBe(`${line}  STAYS ON AWS, outside the stack`);
  });

  it("says that a version goes with its function, only when that function goes", () => {
    const version: ResourceChange = {
      Action: "Remove",
      LogicalResourceId: "FirstVersion",
      PhysicalResourceId: "arn:aws:lambda:eu-central-1:123:function:app:1",
      ResourceType: "AWS::Lambda::Version",
      PolicyAction: "Retain",
    };
    const withFunction = (change: ResourceChange) =>
      describeChange(version, [
        { ResourceChange: version },
        {
          ResourceChange: {
            Action: "Remove",
            PhysicalResourceId: "app",
            ResourceType: "AWS::Lambda::Function",
            PolicyAction: "Delete",
            ...change,
          },
        },
      ]);
    const line = "Remove  FirstVersion  AWS::Lambda::Version";
    const stays = `${line}  STAYS ON AWS, outside the stack`;
    expect(withFunction({})).toBe(`${line}  GOES WITH ITS FUNCTION`);
    expect(withFunction({ Action: "Modify" })).toBe(stays);
    expect(withFunction({ PolicyAction: "Retain" })).toBe(stays);
    expect(withFunction({ PhysicalResourceId: "other" })).toBe(stays);
    expect(describeChange(version)).toBe(stays);
  });
});
