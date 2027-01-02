import { allStacks } from "./remove-registry";
import { gh, gitHubSubject, limitEnvironment, repository } from "./setup";
import { step } from "./shared";
import { confirm, deleteStack, findStack, planStack } from "./stack";
import { nameOf, nightly, tagsFor } from "./stage-names";
import { trialNames } from "./trial";

// The role that GitHub runs the trial with every night, and the environment that may use it. What the
// role can do is in infra/nightly.yaml.

/** The environment on GitHub. .github/workflows/nightly.yml does nothing until it exists. */
const environment = "nightly";

/**
 * The boundary that a trial gives to the role it creates, or undefined when a person runs the trial:
 * the role for GitHub can create a role only with it.
 */
export const nightlyBoundary = (account: string, identity: string) =>
  identity.includes(`:assumed-role/${nameOf(nightly)}-github/`)
    ? `arn:aws:iam::${account}:policy/${nameOf(nightly)}-boundary`
    : undefined;

/** Creates or changes the role, after showing what would change. Then lets only main use it. */
export async function turnOn(account: string, yes: boolean, run = gh) {
  // First, because a wrong name must stop it before anything changes
  const trusted = `${gitHubSubject(undefined, run)}:environment:${environment}`;
  const plan = await planStack({
    stage: nightly,
    template: "infra/nightly.yaml",
    parameters: [
      { ParameterKey: "GitHubSubject", ParameterValue: trusted },
      { ParameterKey: "Trials", ParameterValue: trialNames },
    ],
    tags: tagsFor(nightly),
  });
  if (plan) {
    console.log(`${nameOf(nightly)} would change:`);
    for (const line of plan.lines) console.log(line);
    console.log(`The role trusts ${trusted}, only on main
It can create, change and delete what starts with ${trialNames}, and nothing else`);
    if (!yes && !(await confirm("Make these changes?"))) {
      await plan.discard();
      console.log("Nothing changed.");
      return;
    }
    await step("Change the role", plan.apply);
  } else {
    console.log("The role is up to date: no changes.");
  }
  connectNightly(account, run);
  console.log(
    "From now on the trial runs every night. To see it now: gh workflow run nightly.yml --ref main",
  );
}

/** The last step, because the workflow starts to work once the environment is there. */
export function connectNightly(account: string, run = gh) {
  const repo = repository(run);
  try {
    limitEnvironment(`repos/${repo}/environments/${environment}`, "main", run);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${environment}: NOT limited to main. ${reason.trim()}
AWS has a lock too, the condition on \`ref\` in the role. Run "pnpm aws nightly" again.`,
      { cause: error },
    );
  }
  console.log(`${environment}: only main`);
  // In the environment, so the number that the others use stays as it is. Not a real secret, but the
  // logs of a public repository are public
  const place = ["--repo", repo, "--env", environment];
  run(["secret", "set", "AWS_ACCOUNT_ID", ...place, "--body", account]);
  console.log(
    `Saved the account number as AWS_ACCOUNT_ID of the environment ${environment}.`,
  );
}

/** Whether GitHub runs the trial now, or is about to. */
export function isNightRunning(run = gh) {
  const list = ["run", "list", "--repo", repository(run), "--all"];
  const wanted = ["--workflow", "nightly.yml", "--limit", "20"];
  let found: string;
  try {
    found = run([...list, ...wanted, "--json", "status"]);
  } catch (error) {
    // The project deleted the workflow
    if (/could not find any workflow|HTTP 404/.test(String(error)))
      return false;
    throw error;
  }
  const runs = JSON.parse(found || "[]") as { status: string }[];
  return runs.some(({ status }) => status !== "completed");
}

/** Deletes the environment on GitHub, if it is there. */
export function disconnectNightly(run = gh) {
  const path = `repos/${repository(run)}/environments/${environment}`;
  try {
    run(["api", "-X", "DELETE", path]);
  } catch (error) {
    if (!String(error).includes("HTTP 404")) throw error;
  }
}

/** Takes the role away again, and the environment that used it. */
export async function turnOff(
  yes: boolean,
  {
    find = () => findStack(nightly),
    stacks = allStacks as () => AsyncIterable<{ StackName?: string }>,
    running = isNightRunning,
    ask = confirm,
    disconnect = disconnectNightly,
    remove = () => deleteStack(nightly),
  } = {},
) {
  const hasRole = (await find()) !== undefined;
  // It would name the environment, and GitHub would create it again, without rules
  if (running()) {
    throw new Error(
      "The workflow runs now. Wait for it, or cancel it, and run this again. Nothing changed",
    );
  }
  // The function of a trial that stopped halfway still has the boundary, and AWS keeps one in use
  for await (const { StackName = "" } of stacks()) {
    if (StackName.startsWith(trialNames)) {
      throw new Error(
        `A trial is running or stopped halfway: AWS has ${StackName}. Wait, or remove it as docs/agents/aws.md says. Nothing changed`,
      );
    }
  }
  console.log(`This deletes the role and the boundary of ${nameOf(nightly)}, and the environment ${environment} on GitHub.
The workflow stays and does nothing.`);
  if (!yes && !(await ask("Delete them?"))) {
    console.log("Nothing changed.");
    return;
  }
  // First, so that no night starts without its role
  disconnect();
  if (hasRole) await step("Delete the role", remove);
  console.log("The trial doesn't run at night any more.");
}
