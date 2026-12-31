import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import {
  CreateChangeSetCommand,
  DeleteChangeSetCommand,
  DescribeChangeSetCommand,
  DescribeStacksCommand,
  ExecuteChangeSetCommand,
  waitUntilChangeSetCreateComplete,
  waitUntilStackCreateComplete,
  waitUntilStackUpdateComplete,
} from "@aws-sdk/client-cloudformation";
import {
  UpdateFunctionConfigurationCommand,
  waitUntilFunctionUpdated,
} from "@aws-sdk/client-lambda";
import {
  GetParameterCommand,
  ParameterNotFound,
  PutParameterCommand,
} from "@aws-sdk/client-ssm";
import {
  cfn,
  lambda,
  productionFunction,
  project,
  readSettings,
  ssm,
  step,
} from "./shared";

async function confirm(question: string) {
  if (process.argv.includes("--yes")) return true;
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const answer = await prompt.question(`${question} Type yes: `);
  prompt.close();
  return answer.trim() === "yes";
}

/** Reads a secret of production, and makes one up the first time. */
async function ensureSecret(name: string) {
  const Name = `/${project}/production/${name}`;
  try {
    const { Parameter } = await ssm.send(
      new GetParameterCommand({ Name, WithDecryption: true }),
    );
    if (Parameter?.Value) return Parameter.Value;
  } catch (error) {
    if (!(error instanceof ParameterNotFound)) throw error;
  }
  const Value = randomBytes(32).toString("hex");
  await ssm.send(
    new PutParameterCommand({ Name, Value, Type: "SecureString" }),
  );
  return Value;
}

function gh(args: string[], input?: unknown) {
  const { status, stdout, stderr } = spawnSync("gh", args, {
    encoding: "utf8",
    input: input === undefined ? undefined : JSON.stringify(input),
  });
  if (status !== 0) throw new Error(`gh ${args[0]} failed: ${stderr}`);
  return stdout.trim();
}

const repository = (run = gh) =>
  run(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);

/**
 * How the repository names itself when it signs in. GitHub adds ids to the name for newer
 * repositories, so ask instead of building it: with a wrong name AWS refuses every workflow.
 */
export function gitHubSubject(run = gh) {
  const path = `repos/${repository(run)}/actions/oidc/customization/sub`;
  const subject = run(["api", path, "--jq", '.sub_claim_prefix // ""']);
  if (!subject) {
    throw new Error("GitHub gave no sub_claim_prefix. Set GITHUB_SUBJECT.");
  }
  return subject;
}

/** Creates or updates the shared AWS parts and production, after showing what would change. */
export async function setUp() {
  const [originSecret] = await Promise.all([
    ensureSecret("ORIGIN_SECRET"),
    ensureSecret("BETTER_AUTH_SECRET"),
  ]);

  const stack = { StackName: project };
  const exists = await cfn.send(new DescribeStacksCommand(stack)).then(
    ({ Stacks }) => Stacks?.[0]?.StackStatus !== "REVIEW_IN_PROGRESS",
    (error) => {
      if (String(error).includes("does not exist")) return false;
      throw error;
    },
  );
  const change = { ...stack, ChangeSetName: `setup-${Date.now()}` };
  await cfn.send(
    new CreateChangeSetCommand({
      ...change,
      ChangeSetType: exists ? "UPDATE" : "CREATE",
      TemplateBody: readFileSync("infra/template.yaml", "utf8"),
      Capabilities: ["CAPABILITY_NAMED_IAM"],
      Parameters: [
        { ParameterKey: "OriginSecret", ParameterValue: originSecret },
        {
          ParameterKey: "GitHubSubject",
          ParameterValue: process.env.GITHUB_SUBJECT ?? gitHubSubject(),
        },
      ],
      Tags: [{ Key: "project", Value: project }],
    }),
  );
  const waiting = { client: cfn, minDelay: 2, maxDelay: 5, maxWaitTime: 1800 };
  try {
    await waitUntilChangeSetCreateComplete(waiting, change);
  } catch (error) {
    const { StatusReason = "" } = await cfn.send(
      new DescribeChangeSetCommand(change),
    );
    await cfn.send(new DeleteChangeSetCommand(change));
    if (!/didn't contain changes|No updates/.test(StatusReason)) {
      throw new Error(StatusReason || String(error));
    }
    console.log("The AWS setup is up to date.");
    return applySettings();
  }

  const { Changes = [] } = await cfn.send(new DescribeChangeSetCommand(change));
  for (const { ResourceChange: item } of Changes) {
    const replaced = item?.Replacement === "True" ? "  REPLACED" : "";
    console.log(
      `${item?.Action?.padEnd(8)}${item?.LogicalResourceId}  ${item?.ResourceType}${replaced}`,
    );
  }
  if (!(await confirm("Make these changes?"))) {
    await cfn.send(new DeleteChangeSetCommand(change));
    console.log("Nothing changed.");
    return;
  }
  await step("Change the AWS setup", async () => {
    await cfn.send(new ExecuteChangeSetCommand(change));
    const done = exists
      ? waitUntilStackUpdateComplete
      : waitUntilStackCreateComplete;
    await done({ ...waiting, minDelay: 5, maxDelay: 5 }, stack);
  });
  await applySettings();
}

/** Copies production's values from Parameter Store to the app. */
export async function applySettings() {
  const settings = await readSettings("production");
  const name = { FunctionName: productionFunction };
  await lambda.send(
    new UpdateFunctionConfigurationCommand({
      ...name,
      Environment: { Variables: settings },
    }),
  );
  await waitUntilFunctionUpdated(
    { client: lambda, minDelay: 1, maxDelay: 2, maxWaitTime: 120 },
    name,
  );
  console.log(`Production has ${Object.keys(settings).sort().join(", ")}.`);
  console.log("The next deploy uses them. Previews get theirs from the pool.");
  if (settings.RESEND_API_KEY === "not-set") {
    console.log("RESEND_API_KEY has no value yet, so emails will fail.");
  }
}

/**
 * Which branches may use each GitHub environment. The AWS roles trust these three, and the two that
 * run only main also check the branch, see infra/template.yaml.
 */
const environments = {
  // Pull requests of this repository. GitHub gives those from forks no sign-in
  preview: "refs/pull/*/merge",
  "preview-pool": "main",
  production: "main",
};

/** True when GitHub has no branch rules for this repository: a private one of a Free organization. */
function hasNoBranchRules(repo: string, run: typeof gh) {
  const [isPrivate, ownerType, owner] = run([
    "api",
    `repos/${repo}`,
    "--jq",
    '[.private, .owner.type, .owner.login] | join(" ")',
  ]).split(" ");
  if (isPrivate !== "true" || ownerType !== "Organization") return false;
  // GitHub shows the plan only to owners of the organization. For others it is empty: then try the
  // rules, and stop if GitHub refuses
  return run(["api", `orgs/${owner}`, "--jq", '.plan.name // ""']) === "free";
}

/** Connects the repository to AWS. */
export async function connectGitHub(account: string, run = gh) {
  const repo = repository(run);
  const rules = hasNoBranchRules(repo, run) ? [] : Object.entries(environments);
  if (rules.length === 0) {
    console.log("GitHub's Free plan has no branch rules for a private repo.");
    console.log(
      "Only the AWS roles can keep other branches out of production.",
    );
    console.log("Run `pnpm aws setup` and check them: see docs/agents/aws.md.");
  }
  for (const [name, branch] of rules) {
    const path = `repos/${repo}/environments/${name}`;
    run(["api", "-X", "PUT", path, "--input", "-"], {
      deployment_branch_policy: {
        protected_branches: false,
        custom_branch_policies: true,
      },
    });
    const policies = `${path}/deployment-branch-policies`;
    const { branch_policies: existing } = JSON.parse(
      run(["api", policies]),
    ) as {
      branch_policies: { id: number; name: string }[];
    };
    for (const policy of existing.filter((p) => p.name !== branch)) {
      run(["api", "-X", "DELETE", `${policies}/${policy.id}`]);
    }
    if (!existing.some((policy) => policy.name === branch)) {
      run(["api", "-X", "POST", policies, "--input", "-"], { name: branch });
    }
    console.log(`${name}: only ${branch}`);
  }
  // Not a real secret, but the logs of a public repository are public
  run(["secret", "set", "AWS_ACCOUNT_ID", "--repo", repo, "--body", account]);
  console.log("Saved the account number as AWS_ACCOUNT_ID.");
}
