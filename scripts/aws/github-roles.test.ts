import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { connectGitHub, gitHubSubject } from "./setup";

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
  const [{ Effect, Condition }] = statements as [(typeof statements)[0]];
  expect(Effect).toBe("Allow");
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

  it("GitHubPreview accepts pull requests, and only its own environment", () => {
    const ref = "refs/pull/1/merge";
    expect(accepts("GitHubPreview", token("preview", ref))).toBe(true);
    expect(accepts("GitHubPreview", token("production", ref))).toBe(false);
  });
});

/** Answers like `gh`, and keeps the calls that change something. */
function fakeGitHub(repo: string, plan: string, prefix = "") {
  const changes: string[] = [];
  const run = (args: string[]) => {
    const call = args.join(" ");
    if (call.startsWith("repo view")) return "acme/app";
    if (call.startsWith("api repos/acme/app --jq")) return repo;
    if (call.startsWith("api orgs/acme ")) return plan;
    if (call.includes("oidc/customization/sub --jq")) return prefix;
    if (call.endsWith("deployment-branch-policies")) {
      return JSON.stringify({ branch_policies: [{ id: 7, name: "old" }] });
    }
    changes.push(call);
    return "";
  };
  return { run, changes };
}

describe("connectGitHub", () => {
  const secret = "secret set AWS_ACCOUNT_ID --repo acme/app --body 123";

  it.each([
    ["a public repo", "false Organization acme", "free"],
    ["a private repo on a paid plan", "true Organization acme", "team"],
    ["a private repo whose plan is hidden", "true Organization acme", ""],
    ["a person's private repo", "true User acme", ""],
  ])("limits the branches of %s", async (_, repo, plan) => {
    const { run, changes } = fakeGitHub(repo, plan);
    await connectGitHub("123", run);
    const production = "repos/acme/app/environments/production";
    expect(changes).toContain(`api -X PUT ${production} --input -`);
    expect(changes).toContain(
      `api -X DELETE ${production}/deployment-branch-policies/7`,
    );
    expect(changes).toContain(
      `api -X POST ${production}/deployment-branch-policies --input -`,
    );
    expect(changes.at(-1)).toBe(secret);
  });

  it("asks for no rules where the Free plan has none", async () => {
    const { run, changes } = fakeGitHub("true Organization acme", "free");
    await connectGitHub("123", run);
    expect(changes).toEqual([secret]);
  });
});

describe("gitHubSubject", () => {
  it("uses the name GitHub gives, with or without ids", () => {
    for (const prefix of ["repo:acme/app", "repo:acme@1/app@2"]) {
      expect(gitHubSubject(fakeGitHub("", "", prefix).run)).toBe(prefix);
    }
  });

  it("stops when GitHub gives none", () => {
    expect(() => gitHubSubject(fakeGitHub("", "").run)).toThrow(
      "GITHUB_SUBJECT",
    );
  });
});
