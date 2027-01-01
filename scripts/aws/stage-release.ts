import { isDeepStrictEqual } from "node:util";
import type { Stack } from "@aws-sdk/client-cloudformation";
import {
  GetAliasCommand,
  GetFunctionCommand,
  GetFunctionConfigurationCommand,
  InvokeCommand,
  PublishVersionCommand,
  ResourceNotFoundException,
  UpdateAliasCommand,
  UpdateFunctionCodeCommand,
  UpdateFunctionConfigurationCommand,
  waitUntilFunctionUpdated,
  waitUntilPublishedVersionActive,
} from "@aws-sdk/client-lambda";
import {
  askAddress,
  type Answer,
  healthEvent,
  readStreamed,
  waitUntilHealthy,
} from "./health";
import {
  historyAfterRelease,
  readHistory,
  stepBack,
  type Version,
  writeHistory,
} from "./history";
import { checkImage, docker, imageUri, signInDocker } from "./images";
import { lambda, retryWhileBusy, step } from "./shared";
import { findStack, output } from "./stack";
import { migrate, wakeDatabase } from "./stage-database";
import { checkDigest, stackName } from "./stage-names";
import { appVariables, readStageSettings } from "./stage-settings";

const Name = "live";
const waiting = { client: lambda, minDelay: 1, maxDelay: 2, maxWaitTime: 300 };

/** Where a stage is and where its database is, from what its stack tells. */
export const addresses = (stack: Stack) => ({
  address: output(stack, "Address").replace(/\/$/, ""),
  host: output(stack, "DatabaseHost"),
});

export async function readStage(stage: string) {
  const stack = await findStack(stackName(stage));
  if (!stack) throw new Error(`There is no stage ${stage}. Run "up" first`);
  return addresses(stack);
}

/** The image of one version of a function. */
export async function digestOf(FunctionName: string, Qualifier: string) {
  const { Code } = await lambda.send(
    new GetFunctionCommand({ FunctionName, Qualifier }),
  );
  const digest = Code?.ResolvedImageUri?.split("@")[1];
  if (!digest) throw new Error(`Version ${Qualifier} has no image`);
  return digest;
}

/** What visitors of a stage get now, and what it can go back to. */
export async function readLive(stage: string) {
  const FunctionName = stackName(stage);
  const alias = await lambda
    .send(new GetAliasCommand({ FunctionName, Name }))
    .catch((error) => {
      if (!(error instanceof ResourceNotFoundException)) throw error;
      throw new Error(`There is no stage ${stage}. Run "up" first`);
    });
  const version = alias.FunctionVersion!;
  const history = readHistory(alias.Description);
  return {
    version,
    digest: await digestOf(FunctionName, version),
    history,
    description: alias.Description ?? "",
    revision: alias.RevisionId,
  };
}

type Live = Awaited<ReturnType<typeof readLive>>;

/** Makes a version with the image and the stage's settings of today. No visitor gets it yet. */
async function publish(account: string, stage: string, digest: string) {
  const FunctionName = stackName(stage);
  const [settings, { address, host }] = await Promise.all([
    readStageSettings(stage),
    readStage(stage),
  ]);
  const Variables = appVariables(settings, { stage, digest, address, host });
  // A release that was stopped may have left an update running
  await waitUntilFunctionUpdated(waiting, { FunctionName });
  const now = await lambda.send(
    new GetFunctionConfigurationCommand({ FunctionName }),
  );
  if (!isDeepStrictEqual(now.Environment?.Variables, Variables)) {
    await retryWhileBusy(() =>
      lambda.send(
        new UpdateFunctionConfigurationCommand({
          FunctionName,
          Environment: { Variables },
        }),
      ),
    );
    await waitUntilFunctionUpdated(waiting, { FunctionName });
  }
  await retryWhileBusy(() =>
    lambda.send(
      new UpdateFunctionCodeCommand({
        FunctionName,
        ImageUri: imageUri(account, digest),
      }),
    ),
  );
  await waitUntilFunctionUpdated(waiting, { FunctionName });
  const { Version: version } = await retryWhileBusy(() =>
    lambda.send(
      new PublishVersionCommand({
        FunctionName,
        // Lambda refuses when another release changed the image in the meantime
        CodeSha256: digest.slice("sha256:".length),
      }),
    ),
  );
  if (!version) throw new Error("Lambda returned no version");
  await waitUntilPublishedVersionActive(waiting, {
    FunctionName,
    Qualifier: version,
  });
  return version;
}

/** Asks one version directly, whatever visitors get. */
async function askVersion(
  FunctionName: string,
  Qualifier: string,
): Promise<Answer> {
  const { Payload, FunctionError } = await lambda.send(
    new InvokeCommand({
      FunctionName,
      Qualifier,
      Payload: JSON.stringify(healthEvent()),
    }),
  );
  const text = Payload?.transformToString() ?? "";
  return FunctionError
    ? { problem: `${FunctionError} ${text.slice(0, 300)}` }
    : readStreamed(text);
}

/**
 * Gives visitors another version, and the one from before again if it doesn't work. The version has
 * to answer by itself first: the public address doesn't say which version answered.
 */
async function switchTo(
  stage: string,
  live: Live,
  next: { version: string; history: string[] },
) {
  const FunctionName = stackName(stage);
  const { address } = await readStage(stage);
  await step(`Check version ${next.version}`, () =>
    waitUntilHealthy(() => askVersion(FunctionName, next.version)),
  ).catch((error) => {
    throw new Error(
      `Version ${next.version} doesn't work, so visitors still get version ${live.version}. ${String(error)}`,
    );
  });
  const move = (
    FunctionVersion: string,
    Description: string,
    RevisionId?: string,
  ) =>
    lambda.send(
      new UpdateAliasCommand({
        FunctionName,
        Name,
        FunctionVersion,
        Description,
        RevisionId,
      }),
    );
  // With the revision, AWS refuses when somebody else moved it since
  const moved = await step(`Switch to version ${next.version}`, () =>
    move(next.version, writeHistory(next.history), live.revision),
  );
  // Shorter, because visitors get it already. The check before has woken the database. For half a
  // second the address can still give the old version, so a few good answers are not enough
  const checkAddress = () =>
    waitUntilHealthy(() => askAddress(address), { seconds: 30, inARow: 6 });
  try {
    await step("Check the address", checkAddress);
  } catch (error) {
    await step(`Put version ${live.version} back`, async () => {
      await move(live.version, live.description, moved.RevisionId);
      if (live.history) await checkAddress();
    });
    throw new Error(
      `Version ${next.version} doesn't work at the address, so version ${live.version} is back. ${String(error)}`,
    );
  }
  return address;
}

/** Runs an image on a stage: first its migrations, then the app. */
export async function release(account: string, stage: string, wanted: string) {
  const digest = checkDigest(wanted);
  const live = await readLive(stage);
  const { host } = await readStage(stage);
  await checkImage(digest);
  await step("Get the image", async () => {
    await signInDocker(account);
    docker(["pull", "--quiet", imageUri(account, digest)], { quiet: true });
  });
  await step("Wake the database", () => wakeDatabase(host));
  await step("Run new migrations", () => migrate(account, digest, host));
  const version = await step("Make a version of the function", () =>
    publish(account, stage, digest),
  );
  const next: Version = { version, digest };
  const address = await switchTo(stage, live, {
    version,
    history: historyAfterRelease(live, live.history, next),
  });
  console.log(`${stage} runs ${digest}\n${address}`);
}

/** Runs on one stage the image that another one runs now. */
export async function promote(account: string, from: string, to: string) {
  const { history, digest } = await readLive(from);
  if (!history) throw new Error(`${from} runs nothing yet`);
  if (from === to) throw new Error("Give two different stages");
  console.log(`${from} runs ${digest}`);
  await release(account, to, digest);
}

/** Puts the image from before back. The database stays as it is. */
export async function back(stage: string) {
  const live = await readLive(stage);
  const next = stepBack(live.history);
  const address = await switchTo(stage, live, next);
  const digest = await digestOf(stackName(stage), next.version);
  console.log(`${stage} runs ${digest} again\n${address}`);
}
