import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { connectGitHub, describeChange, gitHubSubject } from "./setup";

const issuer = "token.actions.githubusercontent.com";
const subject = "repo:acme/app";

type Template = {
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
      };
    }
  >;
};
const template = Bun.YAML.parse(
  readFileSync("infra/template.yaml", "utf8"),
) as Template;

/**
 * Whether the role's trust policy accepts a token. Not IAM itself, only its documented rule for
 * StringEquals: every key must be in the token with exactly this value.
 */
function accepts(role: string, token: Record<string, string>) {
  const statements =
    template.Resources[role]?.Properties.AssumeRolePolicyDocument.Statement;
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
      value.replace("${GitHubSubject}", subject),
  );
}

/** What GitHub signs for a job that uses an environment: `sub` never has the branch. */
const token = (environment: string, ref: string) => ({
  aud: "sts.amazonaws.com",
  sub: `${subject}:environment:${environment}`,
  ref,
});

describe("the roles GitHub signs in with", () => {
  it.each([
    ["GitHubProduction", "production"],
    ["GitHubPool", "preview-pool"],
  ])("%s accepts only main", (role, environment) => {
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
    ["GitHubProduction", "production", "refs/heads/main"],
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

type Call = (args: string[], input?: unknown) => string;

/** Answers like `gh`, with environments that keep their rules. `answer` can replace an answer. */
function fakeGitHub(prefix = "", answer?: (call: string) => string | void) {
  const changes: string[] = [];
  const rules: Record<string, { id: number; name: string; type: string }[]> = {
    // A tag called main is not the branch
    production: [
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

    if (call.startsWith("secret set")) {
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
  const list = "environments/production/deployment-branch-policies";

  // Whatever the plan is: GitHub doesn't say "no" in advance, so the script always tries
  it("limits the three environments, then saves the account", async () => {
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
      production: ["branch main"],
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
      production: onlyTheList,
    });
    // Never an empty list on the way, which would let every branch in
    const onProduction = changes.filter((call) => call.includes(list));
    expect(onProduction[0]).toContain("-X POST");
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
    expect(String(error)).toContain("the condition on `ref` in their roles");
    expect(changes).not.toContain(secret);
  });

  it("keeps the old rules when GitHub accepts the new one without keeping it", async () => {
    const { run, changes, rules } = fakeGitHub("", (call) =>
      call.startsWith("api -X POST") ? "" : undefined,
    );
    const before = structuredClone(rules.production);
    const error = await connectGitHub("123", run).catch((e: Error) => e);
    expect(String(error)).toContain("It has: tag main, branch old");
    expect(rules.production).toEqual(before);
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
        if (call === "api repos/acme/app/environments/production") {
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

  it.each(["preview", "preview-pool", "production"])(
    "limits the other environments when GitHub refuses %s, and names only that one",
    async (refused) => {
      const { run, changes, rules } = fakeGitHub("", (call) =>
        call === `api -X PUT repos/acme/app/environments/${refused} --input -`
          ? refuse()
          : undefined,
      );
      const error = await connectGitHub("123", run).catch((e: Error) => e);
      const names = ["preview", "preview-pool", "production"];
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

describe("describeChange", () => {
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
});
