import {
  paginateDescribeStacks,
  type Stack,
} from "@aws-sdk/client-cloudformation";
import { imageUri, newestImage } from "./images";
import { cfn, project, step } from "./shared";
import { confirm, deleteStack, findStack, planStack } from "./stack";
import { prepareDatabase } from "./stage-database";
import { checkDown, isProtected, stackName, tagsFor } from "./stage-names";
import { addresses, readLive, readStage } from "./stage-release";
import {
  createSecret,
  deleteSettings,
  missingSecrets,
  readStageSettings,
} from "./stage-settings";

/** Creates or updates a stage, after showing what would change. It releases nothing. */
export async function up(account: string, stage: string, yes: boolean) {
  const name = stackName(stage);
  const existing = await findStack(name);
  const plan = await planStack({
    name,
    template: "infra/stage.yaml",
    parameters: [
      // Releases change the image on the function itself, and this must not undo them
      existing
        ? { ParameterKey: "Image", UsePreviousValue: true }
        : {
            ParameterKey: "Image",
            ParameterValue: imageUri(account, await newestImage()),
          },
      {
        ParameterKey: "Protected",
        ParameterValue: String(isProtected(stage)),
      },
    ],
    tags: tagsFor(stage),
  });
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

const tag = ({ Tags }: Stack, key: string) =>
  Tags?.find((t) => t.Key === key)?.Value;

/** Prints every stage with the image it runs and the one it can go back to. */
export async function listStages() {
  let found = false;
  for await (const { Stacks } of paginateDescribeStacks({ client: cfn }, {})) {
    for (const stack of Stacks ?? []) {
      const stage = tag(stack, "stage");
      if (!stage || tag(stack, "project") !== project) continue;
      if (stack.StackName !== stackName(stage)) continue;
      found = true;
      console.log(`${stage}  ${stack.StackStatus}`);
      if (!/^(CREATE|UPDATE.*)_COMPLETE$/.test(stack.StackStatus!)) continue;
      const { history, digest, before } = await readLive(stage);
      console.log(`  runs     ${history ? digest : "nothing yet"}`);
      console.log(`  before   ${before ?? "nothing"}`);
      console.log(`  address  ${addresses(stack).address}`);
    }
  }
  if (!found) console.log("There are no stages.");
}

/** Deletes a stage and everything it made, data included. The images stay. */
export async function down(stage: string, flags: string[]) {
  const name = stackName(stage);
  checkDown(stage, flags);
  const stack = await findStack(name);
  const settings = Object.keys(await readStageSettings(stage));
  if (!stack && settings.length === 0) {
    throw new Error(`There is no stage ${stage}`);
  }
  console.log(`This deletes the stage ${stage} forever:
  the database with all its data and its backups
  the function, its address and its logs
  the settings and secrets: ${settings.sort().join(", ") || "none"}`);
  const sure = flags.includes("--yes") && !isProtected(stage);
  if (!sure && !(await confirm("Delete all of it?", stage))) {
    console.log("Nothing changed.");
    return;
  }

  if (stack) {
    const locked = stack.Parameters?.some(
      (p) => p.ParameterKey === "Protected" && p.ParameterValue === "true",
    );
    if (locked && !stack.StackStatus?.startsWith("DELETE")) {
      const unlock = await planStack({
        name,
        parameters: [
          { ParameterKey: "Image", UsePreviousValue: true },
          { ParameterKey: "Protected", ParameterValue: "false" },
        ],
        tags: stack.Tags ?? [],
      });
      if (unlock) await step("Unlock the database", unlock.apply);
    }
    await step("Delete the stage", () => deleteStack(name));
  }
  // Last, so a delete that fails can run again
  await deleteSettings(stage, settings);
  console.log(`The stage ${stage} is gone. Its images are still there.`);
}
