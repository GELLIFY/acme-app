import { describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";

import { trialTag } from "./leftovers";
import {
  connectNightly,
  disconnectNightly,
  isNightRunning,
  nightlyBoundary,
  turnOff,
} from "./nightly";
import { project } from "./shared";
import { checkOurs, nameOf, nightly, stackName, tagsFor } from "./stage-names";
import { trialNames, trialPrefix } from "./trial";
import { trialRegistry } from "./trial-aws";

type Statement = {
  Effect: string;
  Action: string | string[];
  Resource: string | string[];
  Condition?: Record<string, Record<string, string>>;
};
type Policy = { PolicyDocument: { Statement: Statement[] } };
const read = (file: string) =>
  Bun.YAML.parse(readFileSync(file, "utf8")) as {
    Parameters: Record<string, { Default?: string }>;
    Resources: Record<
      string,
      {
        Properties: Policy & {
          RoleName: string;
          MaxSessionDuration: number;
          PermissionsBoundary: unknown;
          AssumeRolePolicyDocument: { Statement: Statement[] };
          Policies: Policy[];
        };
      }
    >;
  };
const { Resources } = read("infra/nightly.yaml");
const stage = read("infra/stage.yaml");
const role = Resources.GitHub!.Properties;
const statements = role.Policies.flatMap((p) => p.PolicyDocument.Statement);
const rights = statements.filter(({ Effect }) => Effect !== "Deny");
const refusals = statements.filter(({ Effect }) => Effect === "Deny");
const boundary = Resources.Boundary!.Properties.PolicyDocument.Statement;
const all = <T>(value: T | T[]) => [value].flat() as T[];
const giving = (action: string) =>
  rights.filter(({ Action }) => all(Action).includes(action));

const byStack = {
  StringLike: { "aws:ResourceTag/aws:cloudformation:stack-name": "${Trials}*" },
};
const separator = "-stage-night-";
// CloudFormation doesn't put its own tags on a distribution
const byTags = {
  StringEquals: {
    "aws:ResourceTag/project": [0, [separator, "Trials"]] as unknown as string,
  },
  StringLike: { [`aws:ResourceTag/${trialTag}`]: `${trialPrefix}*` },
};

describe("the role that GitHub runs the trial with", () => {
  it("is for one environment of one repository, and only on main", () => {
    const issuer = "token.actions.githubusercontent.com";
    expect(role.AssumeRolePolicyDocument.Statement).toHaveLength(1);
    expect(role.AssumeRolePolicyDocument.Statement[0]).toMatchObject({
      Action: "sts:AssumeRoleWithWebIdentity",
      Condition: {
        StringEquals: {
          [`${issuer}:aud`]: "sts.amazonaws.com",
          [`${issuer}:sub`]: "GitHubSubject",
          [`${issuer}:ref`]: "refs/heads/main",
        },
      },
    });
  });

  it("reaches only the names of trials, and its own isn't one", () => {
    for (const name of [
      nameOf(nightly),
      `${nameOf(nightly)}-github`,
      `${nameOf(nightly)}-boundary`,
      stackName("staging"),
      stackName("production"),
      // A stage that only looks like a trial
      stackName("nightly"),
      `${project}-images`,
      project,
    ]) {
      expect(name.startsWith(trialNames)).toBe(false);
    }
    expect(trialRegistry("night-a").startsWith(trialNames)).toBe(true);
    // How the template takes the project out of it, for the tag of a distribution
    expect(trialNames.split(separator)).toEqual([project, ""]);
  });

  // All that AWS can't limit by name, so that a new one has to be written here too
  it("has these rights on other names, and each has another limit or only reads", () => {
    const isNamed = (arn: string) => /[:/]\$\{Trials\}\*(\/\*)?$/.test(arn);
    const others = rights.flatMap(({ Action, Resource, Condition }) =>
      all(Resource)
        .filter((arn) => !isNamed(arn))
        .flatMap((arn) =>
          all(Action).map((action) => [
            action,
            arn.replace(/^arn:.*\$\{AWS::AccountId\}:/, ""),
            Condition,
          ]),
        ),
    );
    const throughAStack = {
      "ForAnyValue:StringEquals": {
        "aws:CalledVia": "cloudformation.amazonaws.com",
      },
    };
    const sort = (rows: unknown[][]) =>
      rows.map((row) => JSON.stringify(row)).sort();
    expect(sort(others)).toEqual(
      sort([
        ["ecr:GetAuthorizationToken", "*", undefined],
        ...["cluster-pg", "pg", "og", "subgrp"].flatMap((kind) =>
          ["rds:CreateDBCluster", "rds:CreateDBInstance"].map((action) => [
            action,
            `${kind}:default*`,
            undefined,
          ]),
        ),
        ["rds-db:connect", "dbuser:*/app", byStack],
        ["rds-db:connect", "dbuser:*/postgres", byStack],
        ...[
          "DeleteDistribution",
          "GetDistribution",
          "GetDistributionConfig",
          "ListTagsForResource",
          "UpdateDistribution",
        ].map((name) => [`cloudfront:${name}`, "distribution/*", byTags]),
        ...[
          "CreateCachePolicy",
          "CreateDistribution",
          "CreateFunction",
          "DeleteCachePolicy",
          "GetCachePolicy",
          "TagResource",
        ].map((name) => [`cloudfront:${name}`, "*", throughAStack]),
        ["cloudfront:ListCachePolicies", "*", undefined],
        ["logs:DescribeLogGroups", "*", undefined],
        ["rds:DescribeDBClusterAutomatedBackups", "*", undefined],
        ["rds:DescribeDBClusterSnapshots", "*", undefined],
        ["rds:DescribeDBInstances", "*", undefined],
        ["tag:GetResources", "*", undefined],
      ]),
    );
  });

  it("can't make a role without the boundary, or take a boundary away", () => {
    for (const action of ["iam:CreateRole", "iam:PutRolePolicy"]) {
      expect(giving(action)).toHaveLength(1);
      expect(giving(action)[0]?.Condition).toEqual({
        StringEquals: { "iam:PermissionsBoundary": "Boundary" },
      });
    }
    expect(giving("iam:PassRole")[0]?.Condition).toEqual({
      StringEquals: { "iam:PassedToService": "lambda.amazonaws.com" },
    });
    const ofRoles = rights
      .flatMap(({ Action }) => all(Action))
      .filter((action) => /^(iam|sts):/.test(action));
    // Without a right to attach a policy, change a boundary or a trust, or take another role
    expect(ofRoles.sort()).toEqual([
      "iam:CreateRole",
      "iam:DeleteRole",
      "iam:DeleteRolePolicy",
      "iam:GetRole",
      "iam:GetRolePolicy",
      "iam:ListAttachedRolePolicies",
      "iam:ListRolePolicies",
      "iam:PassRole",
      "iam:PutRolePolicy",
      "iam:TagRole",
    ]);
  });

  it("reaches only roles whose own name is a trial's, and no role with a path", () => {
    // As IAM reads a pattern: `*` is any text, also with a slash in it
    const fits = (action: string, arn: string) => (statement: Statement) => {
      const isIn = (patterns: string | string[], text: string) =>
        all(patterns).some((pattern) =>
          new RegExp(
            `^${pattern
              .split("*")
              .map((text) => RegExp.escape(text))
              .join(".*")}$`,
          ).test(text),
        );
      return isIn(statement.Action, action) && isIn(statement.Resource, arn);
    };
    const arn = (name: string) =>
      `arn:\${AWS::Partition}:iam::\${AWS::AccountId}:role/${name}`;
    const ofRoles = rights
      .flatMap(({ Action }) => all(Action))
      .filter((action) => action.startsWith("iam:"));
    expect(ofRoles).toContain("iam:CreateRole");
    for (const action of ofRoles) {
      const may = (name: string) =>
        rights.some(fits(action, arn(name))) &&
        !refusals.some(fits(action, arn(name)));
      expect(may("${Trials}a-app")).toBe(true);
      for (const name of [
        "${Trials}a/anything",
        "${Trials}/anything",
        "${Trials}a/b/${Trials}a-app",
        "path/${Trials}a-app",
        "aws-service-role/rds.amazonaws.com/AWSServiceRoleForRDS",
        "anything",
      ]) {
        expect([action, name, may(name)]).toEqual([action, name, false]);
      }
    }
    // AWS makes this one for the first database of an account. The role may not ask for it, because
    // nothing allows it: no refusal stands in the way of a right that somebody adds
    const own = arn("aws-service-role/rds.amazonaws.com/AWSServiceRoleForRDS");
    const asking = fits("iam:CreateServiceLinkedRole", own);
    expect(statements.some(asking)).toBe(false);
  });

  it("names every right, and refuses only roles with a path", () => {
    expect(refusals).toHaveLength(1);
    for (const { Effect, Action } of [...rights, ...boundary]) {
      expect(Effect).toBe("Allow");
      for (const action of all(Action)) expect(action).not.toContain("*");
    }
  });

  it("can't bring into a stack something that exists already", () => {
    expect(giving("cloudformation:CreateChangeSet")).toHaveLength(1);
    expect(giving("cloudformation:CreateChangeSet")[0]?.Condition).toEqual({
      Null: { "cloudformation:ImportResourceTypes": "true" },
    });
    for (const action of ["CreateStack", "UpdateStack", "CreateResource"]) {
      expect(giving(`cloudformation:${action}`)).toEqual([]);
    }
  });

  it("stays signed in longer than the trial may take", () => {
    expect(role.MaxSessionDuration).toBe(7200);
  });
});

describe("the boundary of the roles that a trial makes", () => {
  it("allows what a stage's function has, on trials alone", () => {
    const app = stage.Resources.AppRole!.Properties;
    const actions = (statements: Statement[]) =>
      statements.flatMap(({ Action }) => all(Action)).sort();
    expect(actions(boundary)).toEqual(
      actions(app.Policies.flatMap((p) => p.PolicyDocument.Statement)),
    );
    const [logs, database] = boundary;
    expect(boundary).toHaveLength(2);
    expect(logs?.Resource).toEndWith(":log-group:/${Trials}*");
    expect(database?.Resource).toEndWith(":dbuser:*/app");
    expect(database?.Condition).toEqual(byStack);
  });

  it("is on the function's role only when a trial asks for it", () => {
    expect(stage.Parameters.Boundary).toMatchObject({ Default: "" });
    const app = stage.Resources.AppRole!.Properties;
    for (const value of [app.PermissionsBoundary, app.RoleName]) {
      expect(value).toMatchObject([
        "HasBoundary",
        expect.anything(),
        "AWS::NoValue",
      ]);
    }
  });

  it("is given by a trial that signed in with the role, and by no other", () => {
    const sts = "arn:aws:sts::1:assumed-role";
    expect(nightlyBoundary("1", `${sts}/${project}-nightly-github/run`)).toBe(
      `arn:aws:iam::1:policy/${project}-nightly-boundary`,
    );
    for (const name of ["Administrator", `${project}-nightly-github-2`]) {
      expect(nightlyBoundary("1", `${sts}/${name}/me`)).toBeUndefined();
    }
  });
});

it("knows its own stack, and takes no stage for it", () => {
  expect(() =>
    checkOurs({ Tags: tagsFor(nightly, {}) }, nightly),
  ).not.toThrow();
  for (const Tags of [tagsFor("nightly", {}), tagsFor(undefined, {}), []]) {
    expect(() => checkOurs({ Tags }, nightly)).toThrow("Nothing changed");
  }
});

describe("the environment on GitHub", () => {
  /** Answers like `gh` for an environment whose only rule is this one. */
  function fakeGitHub(rule: string) {
    const calls: string[] = [];
    const run = (args: string[]) => {
      const call = args.join(" ");
      calls.push(call);
      if (call.startsWith("repo view")) return "acme/app";
      if (call.endsWith("deployment-branch-policies")) {
        const rules = [{ id: 1, name: rule, type: "branch" }];
        return JSON.stringify({ branch_policies: rules });
      }
      return '{"deployment_branch_policy":{"custom_branch_policies":true}}';
    };
    return { calls, run };
  }

  it("lets in only main, and gets the account last", () => {
    const { calls, run } = fakeGitHub("main");
    connectNightly("123", run);
    expect(calls.at(-1)).toBe(
      "secret set AWS_ACCOUNT_ID --repo acme/app --env nightly --body 123",
    );
    const others = calls.filter((call) =>
      /environments\/(?!nightly)/.test(call),
    );
    expect(others).toEqual([]);
  });

  it("gets no account when GitHub keeps another rule", () => {
    const { calls, run } = fakeGitHub("old");
    expect(() => connectNightly("123", run)).toThrow("NOT limited to main");
    expect(calls.join()).not.toContain("secret set");
  });

  it("can be gone already when the role is taken away", () => {
    const answer = (error: string) => (args: string[]) => {
      if (args[0] === "repo") return "acme/app";
      throw new Error(error);
    };
    expect(() => disconnectNightly(answer("HTTP 404"))).not.toThrow();
    expect(() => disconnectNightly(answer("HTTP 403"))).toThrow("403");
  });
});

describe("turnOff", () => {
  async function run(
    names: string[],
    { yes = true, answer = true, running = false, role = true } = {},
  ) {
    const done: string[] = [];
    const log = spyOn(console, "log").mockImplementation(() => {});
    const error = await turnOff(yes, {
      find: async () =>
        role
          ? {
              StackName: nameOf(nightly),
              CreationTime: undefined,
              StackStatus: undefined,
            }
          : undefined,
      running: () => running,
      stacks: async function* () {
        for (const StackName of names) yield { StackName };
      },
      ask: async () => answer,
      disconnect: () => void done.push("environment"),
      remove: async () => void done.push("role"),
    }).catch(String);
    log.mockRestore();
    return { done, error };
  }

  it("deletes the environment first, so no night starts without its role", async () => {
    const { done } = await run([stackName("staging"), nameOf(nightly)]);
    expect(done).toEqual(["environment", "role"]);
  });

  it("waits for a run, or GitHub would make the environment again without rules", async () => {
    const { done, error } = await run([], { running: true });
    expect(done).toEqual([]);
    expect(error).toContain("The workflow runs now");
    const github = (answer: string) => (args: string[]) =>
      args[0] === "repo" ? "acme/app" : answer;
    expect(isNightRunning(github('[{"status":"queued"}]'))).toBe(true);
    expect(isNightRunning(github('[{"status":"completed"}]'))).toBe(false);
    expect(isNightRunning(github(""))).toBe(false);
    const fails = (error: string) => (args: string[]) => {
      if (args[0] === "repo") return "acme/app";
      throw new Error(error);
    };
    expect(isNightRunning(fails("could not find any workflows named a"))).toBe(
      false,
    );
    expect(() => isNightRunning(fails("HTTP 500"))).toThrow("500");
  });

  it("still deletes the environment when the role is gone already", async () => {
    expect((await run([], { role: false })).done).toEqual(["environment"]);
  });

  it("changes nothing without a yes, or while a trial is there", async () => {
    expect((await run([], { yes: false, answer: false })).done).toEqual([]);
    const { done, error } = await run([stackName("night-main")]);
    expect(done).toEqual([]);
    expect(error).toContain("A trial is running or stopped halfway");
  });
});
