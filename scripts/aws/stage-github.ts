import {
  environments,
  gh,
  gitHubSubject,
  limitEnvironment,
  repository,
} from "./setup";
import { findStack } from "./stack";
import { stackName } from "./stage-names";

/**
 * How GitHub names a job that uses the environment of a stage, which has the stage's name. The
 * environments of the previews are in use already, with rules and roles of their own. `production` is
 * too, but it lets in only main, as a stage's has to: there the stage's role stands next to the one of
 * infra/template.yaml.
 */
export function gitHubJob(stage: string, run = gh) {
  stackName(stage); // stops if it can't be a stage
  if (stage !== "production" && Object.hasOwn(environments, stage)) {
    throw new Error(
      `GitHub can't release to a stage called ${stage}: its environment ${stage} belongs to infra/template.yaml`,
    );
  }
  return `${gitHubSubject(undefined, run)}:environment:${stage}`;
}

/** The job that the role of a stage trusts. Empty when the stage has no role. */
async function trustedJob(stage: string) {
  const stack = await findStack(stage);
  if (!stack) throw new Error(`There is no stage ${stage}. Run "up" first`);
  return stack.Parameters?.find((p) => p.ParameterKey === "GitHubSubject")
    ?.ParameterValue;
}

/**
 * Lets GitHub release to a stage: only main can use its environment. It touches no other environment,
 * and it is the last step, because from then on every merge releases to `staging`, and "Promote"
 * releases to `production`.
 */
export async function connectStage(
  account: string,
  stage: string,
  { run = gh, trusted = trustedJob } = {},
) {
  const job = gitHubJob(stage, run);
  const now = await trusted(stage);
  if (now !== job) {
    throw new Error(
      `${now ? `The role of ${stage} trusts ${now}, and not ${job}` : `The stage ${stage} has no role for GitHub`}. Run "pnpm aws up ${stage} --github" first`,
    );
  }
  const repo = repository(run);
  try {
    limitEnvironment(`repos/${repo}/environments/${stage}`, "main", run);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${stage}: NOT limited to main. ${reason.trim()}
So GitHub won't release to it. AWS has a lock too, the condition on \`ref\` in the role.`,
      { cause: error },
    );
  }
  console.log(`${stage}: only main`);
  // Here the number would win over the one that the production of infra/template.yaml signs in with
  const names = ["--json", "name", "--jq", ".[].name"];
  const inUse =
    stage === "production" &&
    run(["secret", "list", "--repo", repo, ...names])
      .split("\n")
      .includes("AWS_ACCOUNT_ID");
  if (inUse) {
    console.log("Kept the AWS_ACCOUNT_ID of the repository.");
  } else {
    // In the environment, so the number that the others use stays as it is. Not a real secret, but
    // the logs of a public repository are public
    const place = ["--repo", repo, "--env", stage];
    run(["secret", "set", "AWS_ACCOUNT_ID", ...place, "--body", account]);
    console.log(
      `Saved the account number as AWS_ACCOUNT_ID of the environment ${stage}.`,
    );
  }
  // The environment says nothing here: the production of infra/template.yaml has the same one
  if (stage === "production") {
    const sign = ["PRODUCTION_STAGE", "--repo", repo, "--body", "true"];
    run(["variable", "set", ...sign]);
    console.log(
      "Set the variable PRODUCTION_STAGE, so Promote releases to this stage.",
    );
  }
}
