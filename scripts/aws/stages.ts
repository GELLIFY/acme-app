import { paginateDescribeStacks } from "@aws-sdk/client-cloudformation";
import { imageUri, newestImage } from "./images";
import { cfn, step } from "./shared";
import { confirm, deleteStack, findStack, planStack } from "./stack";
import { prepareDatabase } from "./stage-database";
import { gitHubJob } from "./stage-github";
import {
  checkDown,
  isOurs,
  isProtected,
  isSure,
  registryName,
  stackName,
  stageParameters,
  tagsFor,
} from "./stage-names";
import {
  addresses,
  hasCloudFront,
  readLive,
  readStage,
  readVersion,
} from "./stage-release";
import {
  createSecret,
  deleteSettings,
  fitsSite,
  planSecrets,
  readStageSettings,
} from "./stage-settings";

/**
 * Creates or updates a stage, after showing what would change. It releases nothing. With `github` the
 * stage also gets a role for GitHub, and with `cloudFront` it gets CloudFront in front. Without, it
 * keeps what it has.
 */
export async function up(
  account: string,
  stage: string,
  {
    yes,
    github,
    cloudFront,
    boundary,
  }: { yes: boolean; github: boolean; cloudFront: boolean; boundary?: string },
) {
  // First, because a wrong name must stop it before anything changes
  const trusted = github ? gitHubJob(stage) : undefined;
  const existing = await findStack(stage);
  const settings = await readStageSettings(stage);
  const { created, originSecret } = planSecrets(settings, {
    cloudFront: cloudFront || hasCloudFront(existing),
  });
  const change = async (values: Record<string, string>) => ({
    stage,
    template: "infra/stage.yaml",
    parameters: stageParameters(await findStack(stage), values),
    tags: tagsFor(stage),
  });
  const plan = await planStack(
    await change({
      // Only the first one. Releases change the image on the function itself, and this must not
      // undo them
      ...(!existing && { Image: imageUri(account, await newestImage()) }),
      // Not while creating it, or AWS couldn't undo a creation that fails
      Protected: String(isProtected(stage) && existing !== undefined),
      ...(trusted && { GitHubSubject: trusted, Registry: registryName() }),
      ...(originSecret && { OriginSecret: originSecret }),
      // Only a trial has one, see trial-aws.ts
      ...(boundary && { Boundary: boundary }),
    }),
  );
  const missing = Object.entries(created);

  if (plan || missing.length > 0) {
    console.log(`The stage ${stage} would change:`);
    for (const line of plan?.lines ?? []) console.log(line);
    for (const [name] of missing) console.log(`Add     ${name}  secret`);
    if (trusted) {
      console.log(`The role for GitHub trusts ${trusted}, only on main`);
    }
    if (!yes && !(await confirm("Make these changes?"))) {
      await plan?.discard();
      console.log("Nothing changed.");
      return;
    }
    if (plan) await step("Change the stage", plan.apply);
    if (!existing && isProtected(stage)) {
      const lock = await planStack(await change({ Protected: "true" }));
      if (lock) await step("Protect the database", lock.apply);
    }
    // After the stack: a release that runs meanwhile must not ask for a secret that CloudFront
    // doesn't send yet
    for (const [name, value] of missing) await createSecret(stage, name, value);
  }

  // Also when nothing else changed: an earlier run may have stopped before it
  const { host, ...site } = await readStage(stage);
  const prepared = await step("Look at the database", () =>
    prepareDatabase(host),
  );
  if (prepared) console.log("Created the app's database user.");
  if (!plan && missing.length === 0 && !prepared) {
    console.log(`The stage ${stage} is up to date: no changes.`);
  }
  const { history, digest, variables } = await readLive(stage);
  if (!history) {
    console.log(
      `Its address will be ${site.address}\nIt answers after: pnpm aws release ${stage} <digest>`,
    );
  } else if (fitsSite(variables, site, await readStageSettings(stage))) {
    console.log(`It is at ${site.address}`);
  } else {
    console.log(
      `Its address will be ${site.address}\nThe app doesn't have CloudFront's settings yet. To finish: pnpm aws release ${stage} ${digest}`,
    );
  }
}

/** Prints every stage with the image it runs and those it can go back to. */
export async function listStages() {
  let found = false;
  for await (const { Stacks } of paginateDescribeStacks({ client: cfn }, {})) {
    for (const stack of Stacks ?? []) {
      const stage = stack.Tags?.find((tag) => tag.Key === "stage")?.Value;
      if (!stage || !isOurs(stack.Tags, stage)) continue;
      found = true;
      console.log(`${stage}  ${stack.StackStatus}`);
      if (!/^(CREATE|UPDATE.*)_COMPLETE$/.test(stack.StackStatus!)) continue;
      const { history, digest, variables } = await readLive(stage);
      const site = addresses(stack);
      console.log(`  address  ${site.address}`);
      if (
        history &&
        // Before the secrets, so that they are read only when they are needed
        site.cloudFront &&
        !fitsSite(variables, site, await readStageSettings(stage))
      ) {
        // First `up`: only that one can tell whether CloudFront has the secret of today
        console.log(
          `  pending  The app doesn't have CloudFront's settings. Run "pnpm aws up ${stage}", then the release it prints`,
        );
      }
      console.log(`  runs     ${history ? digest : "nothing yet"}`);
      for (const version of history ?? []) {
        const before = await readVersion(stackName(stage), version);
        console.log(`  before   ${before.digest}`);
      }
    }
  }
  if (!found) console.log("There are no stages.");
}

/** Deletes a stage and everything it made, data included. The images stay. */
export async function down(stage: string, flags: string[]) {
  checkDown(stage, flags);
  const stack = await findStack(stage);
  const settings = Object.keys(await readStageSettings(stage));
  if (!stack && settings.length === 0) {
    throw new Error(`There is no stage ${stage}`);
  }
  console.log(`This deletes the stage ${stage} forever:
  the database with all its data and its backups
  the function, its address and its logs
  CloudFront, if it has it
  the role for GitHub, if it has one
  the settings and secrets: ${settings.sort().join(", ") || "none"}`);
  if (!isSure(stage, flags) && !(await confirm("Delete all of it?", stage))) {
    console.log("Nothing changed.");
    return;
  }

  if (stack) {
    const locked = stack.Parameters?.some(
      (p) => p.ParameterKey === "Protected" && p.ParameterValue === "true",
    );
    if (locked && !stack.StackStatus?.startsWith("DELETE")) {
      const unlock = await planStack({
        stage,
        parameters: stageParameters(stack, { Protected: "false" }),
        tags: stack.Tags ?? [],
      });
      if (unlock) await step("Unlock the database", unlock.apply);
    }
    await step("Delete the stage", () => deleteStack(stage));
  }
  // Last, so a delete that fails can run again
  await deleteSettings(stage, settings);
  console.log(`The stage ${stage} is gone. Its images are still there.`);
}
