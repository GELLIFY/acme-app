import {
  type Parameter,
  paginateDescribeStacks,
} from "@aws-sdk/client-cloudformation";
import { imageUri, newestImage } from "./images";
import { cfn, step } from "./shared";
import { confirm, deleteStack, findStack, planStack } from "./stack";
import { prepareDatabase } from "./stage-database";
import {
  checkDown,
  isOurs,
  isProtected,
  isSure,
  stackName,
  tagsFor,
} from "./stage-names";
import { addresses, digestOf, readLive, readStage } from "./stage-release";
import {
  createSecret,
  deleteSettings,
  missingSecrets,
  readStageSettings,
} from "./stage-settings";

/** Creates or updates a stage, after showing what would change. It releases nothing. */
export async function up(account: string, stage: string, yes: boolean) {
  const existing = await findStack(stage);
  const change = (image: Parameter, locked: boolean) => ({
    stage,
    template: "infra/stage.yaml",
    parameters: [
      image,
      { ParameterKey: "Protected", ParameterValue: String(locked) },
    ],
    tags: tagsFor(stage),
  });
  const sameImage = { ParameterKey: "Image", UsePreviousValue: true };
  const plan = await planStack(
    change(
      // Releases change the image on the function itself, and this must not undo them
      existing
        ? sameImage
        : {
            ParameterKey: "Image",
            ParameterValue: imageUri(account, await newestImage()),
          },
      // Not while creating it, or AWS couldn't undo a creation that fails
      isProtected(stage) && existing !== undefined,
    ),
  );
  const missing = missingSecrets(await readStageSettings(stage));

  if (plan || missing.length > 0) {
    console.log(`The stage ${stage} would change:`);
    for (const line of plan?.lines ?? []) console.log(line);
    for (const secret of missing) console.log(`Add     ${secret}  secret`);
    if (!yes && !(await confirm("Make these changes?"))) {
      await plan?.discard();
      console.log("Nothing changed.");
      return;
    }
    if (plan) await step("Change the stage", plan.apply);
    if (!existing && isProtected(stage)) {
      const lock = await planStack(change(sameImage, true));
      if (lock) await step("Protect the database", lock.apply);
    }
    for (const secret of missing) await createSecret(stage, secret);
  }

  // Also when nothing else changed: an earlier run may have stopped before it
  const { address, host } = await readStage(stage);
  const prepared = await step("Look at the database", () =>
    prepareDatabase(host),
  );
  if (prepared) console.log("Created the app's database user.");
  if (!plan && missing.length === 0 && !prepared) {
    console.log(`The stage ${stage} is up to date: no changes.`);
  }
  const { history } = await readLive(stage);
  console.log(
    history
      ? `It is at ${address}`
      : `Its address will be ${address}\nIt answers after: pnpm aws release ${stage} <digest>`,
  );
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
      const { history, digest } = await readLive(stage);
      console.log(`  address  ${addresses(stack).address}`);
      console.log(`  runs     ${history ? digest : "nothing yet"}`);
      for (const version of history ?? []) {
        console.log(`  before   ${await digestOf(stackName(stage), version)}`);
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
        parameters: [
          { ParameterKey: "Image", UsePreviousValue: true },
          { ParameterKey: "Protected", ParameterValue: "false" },
        ],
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
