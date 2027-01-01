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
  type ResourceChange,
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

export function gh(args: string[], input?: unknown) {
  const { status, stdout, stderr } = spawnSync("gh", args, {
    encoding: "utf8",
    input: input === undefined ? undefined : JSON.stringify(input),
  });
  if (status !== 0) throw new Error(`gh ${args[0]} failed: ${stderr}`);
  return stdout.trim();
}

export const repository = (run = gh) =>
  run(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);

/**
 * How the repository names itself when it signs in. GitHub adds ids to the name for newer
 * repositories, so ask instead of building it: with a wrong name AWS refuses every workflow.
 * It must name this repository and nothing wider, because all three roles trust it.
 */
export function gitHubSubject(wanted = process.env.GITHUB_SUBJECT, run = gh) {
  const repo = repository(run);
  const path = `repos/${repo}/actions/oidc/customization/sub`;
  const subject =
    wanted ?? run(["api", path, "--jq", '.sub_claim_prefix // ""']);
  const [, owner, name] =
    /^repo:([^/@:]+)(?:@\d+)?\/([^/@:]+)(?:@\d+)?$/.exec(subject) ?? [];
  if (`${owner}/${name}` !== repo) {
    const source =
      wanted === undefined
        ? "GitHub gave this name. The roles need GitHub's default format: reset it in the repo's OIDC settings."
        : "It comes from GITHUB_SUBJECT.";
    throw new Error(
      `The roles on AWS would trust "${subject}", which is not the name of ${repo}.
It must be repo:${repo}, where the owner and the repo may each end with @<id>.
${source}`,
    );
  }
  return subject;
}

/** One line of the list a person reads before saying yes. */
export function describeChange(item: ResourceChange = {}) {
  const { Action = "", LogicalResourceId, ResourceType, Replacement } = item;
  // Only AWS knows the value behind "Conditional", and only once it makes the change
  const replaced =
    !Replacement || Replacement === "False"
      ? ""
      : Replacement === "True"
        ? "  REPLACED"
        : "  MAY BE REPLACED";
  return `${Action.padEnd(8)}${LogicalResourceId}  ${ResourceType}${replaced}`;
}

/** Creates or updates the shared AWS parts and production, after showing what would change. */
export async function setUp() {
  // First, because a wrong one must stop the setup before it changes anything
  const subject = gitHubSubject();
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
          ParameterValue: subject,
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
  console.log(`The roles for GitHub trust ${subject}`);
  for (const { ResourceChange: item } of Changes) {
    console.log(describeChange(item));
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
export const environments = {
  // Pull requests of this repository. GitHub gives those from forks no sign-in
  preview: "refs/pull/*/merge",
  "preview-pool": "main",
  production: "main",
};

/** Lets only one branch, or kind of ref, use an environment, and checks that GitHub kept the rule. */
export function limitEnvironment(path: string, branch: string, run: typeof gh) {
  const policies = `${path}/deployment-branch-policies`;
  const read = () =>
    (
      JSON.parse(run(["api", policies])) as {
        branch_policies: { id: number; name: string; type: string }[];
      }
    ).branch_policies;
  // A tag can have the same name
  const isWanted = (rule: { name: string; type: string }) =>
    rule.name === branch && rule.type === "branch";

  run(["api", "-X", "PUT", path, "--input", "-"], {
    deployment_branch_policy: {
      protected_branches: false,
      custom_branch_policies: true,
    },
  });
  const missing = (rules: ReturnType<typeof read>) => {
    const list = rules.map(({ type, name }) => `${type} ${name}`).join(", ");
    return new Error(
      `GitHub didn't keep only this rule. It has: ${list || "none"}`,
    );
  };

  // The new rule first, and the others go only once GitHub shows it: with an empty list GitHub lets
  // every branch in
  if (!read().some(isWanted)) {
    run(["api", "-X", "POST", policies, "--input", "-"], {
      name: branch,
      type: "branch",
    });
  }
  const existing = read();
  if (!existing.some(isWanted)) throw missing(existing);
  for (const policy of existing.filter((rule) => !isWanted(rule))) {
    run(["api", "-X", "DELETE", `${policies}/${policy.id}`]);
  }

  // A request without an error doesn't prove that GitHub did it
  const { deployment_branch_policy: kept } = JSON.parse(run(["api", path])) as {
    deployment_branch_policy: { custom_branch_policies: boolean } | null;
  };
  const rules = read();
  if (rules.length !== 1 || !rules.every(isWanted)) throw missing(rules);
  if (!kept?.custom_branch_policies) {
    throw new Error(
      "GitHub kept the rule but not the limit, so every branch can still use this environment.",
    );
  }
}

/** Connects the repository to AWS. */
export async function connectGitHub(account: string, run = gh) {
  const repo = repository(run);
  const open: string[] = [];
  // All of them, also after a failure: each one that holds is a lock more
  for (const [name, branch] of Object.entries(environments)) {
    try {
      limitEnvironment(`repos/${repo}/environments/${name}`, branch, run);
      console.log(`${name}: only ${branch}`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      open.push(`${name}: NOT limited to ${branch}. ${reason.trim()}`);
    }
  }
  if (open.length > 0) {
    throw new Error(
      `GitHub doesn't limit every environment:
${open.join("\n")}
For production and preview-pool, AWS has a lock too: the condition on \`ref\` in their roles. Check it.
This run saved no AWS_ACCOUNT_ID. That protects nothing: a branch can write the number by itself.
What to do: "When GitHub refuses its lock" in docs/agents/aws.md.`,
    );
  }
  console.log(
    "GitHub doesn't promise these rules for a private repo on its Free plan.",
  );
  console.log("There, rely on the AWS roles: see docs/agents/aws.md.");
  // Not a real secret, but the logs of a public repository are public
  run(["secret", "set", "AWS_ACCOUNT_ID", "--repo", repo, "--body", account]);
  console.log("Saved the account number as AWS_ACCOUNT_ID.");
}
