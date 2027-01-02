import { isDeepStrictEqual } from "node:util";
import type { Stack } from "@aws-sdk/client-cloudformation";
import {
  type FunctionConfiguration,
  GetAliasCommand,
  GetFunctionCommand,
  GetFunctionConfigurationCommand,
  InvokeCommand,
  PreconditionFailedException,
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
  checkVersion,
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
import { addSummary, lambda, retryWhileBusy, setOutput, step } from "./shared";
import { findStack, output } from "./stack";
import { migrate, wakeDatabase } from "./stage-database";
import { checkDigest, stackName } from "./stage-names";
import {
  appVariables,
  fitsSite,
  readStageSettings,
  type Site,
} from "./stage-settings";
import { switchVersion } from "./switch";

const Name = "live";
const waiting = { client: lambda, minDelay: 1, maxDelay: 2, maxWaitTime: 300 };

export const hasCloudFront = (stack?: Stack) =>
  stack?.Outputs?.some(({ OutputKey }) => OutputKey === "Site") ?? false;

/** Where visitors find a stage and where its database is, from what its stack tells. */
export function addresses(stack: Stack): Site & { host: string } {
  const cloudFront = hasCloudFront(stack);
  return {
    address: output(stack, cloudFront ? "Site" : "Address").replace(/\/$/, ""),
    cloudFront,
    host: output(stack, "DatabaseHost"),
  };
}

/** Also stops when the stack isn't a stage of this project, so call it before anything else. */
export async function readStage(stage: string) {
  const stack = await findStack(stage);
  if (!stack) throw new Error(`There is no stage ${stage}. Run "up" first`);
  return addresses(stack);
}

/** The image and the variables of one version of a function. Neither ever changes. */
export async function readVersion(FunctionName: string, Qualifier: string) {
  const { Code, Configuration } = await lambda.send(
    new GetFunctionCommand({ FunctionName, Qualifier }),
  );
  const digest = Code?.ResolvedImageUri?.split("@")[1];
  if (!digest) throw new Error(`Version ${Qualifier} has no image`);
  return { digest, variables: Configuration?.Environment?.Variables ?? {} };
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
    ...(await readVersion(FunctionName, version)),
    history,
    description: alias.Description ?? "",
    revision: alias.RevisionId,
  };
}

type Live = Awaited<ReturnType<typeof readLive>>;

/**
 * Makes one change that AWS refuses when the function or the alias is no longer as this release saw
 * it. Only another release can have changed it.
 */
async function ifAlone<T>(change: () => Promise<T>): Promise<T> {
  try {
    return await retryWhileBusy(change);
  } catch (error) {
    throw error instanceof PreconditionFailedException
      ? new AnotherRelease()
      : error;
  }
}

class AnotherRelease extends Error {
  override message =
    "Another release is running on this stage, so this one stopped. Visitors don't get it. Run it again when the other is done";
}

/** What the app gets on a stage today. */
async function readVariables(stage: string, digest: string) {
  const [settings, site] = await Promise.all([
    readStageSettings(stage),
    readStage(stage),
  ]);
  return appVariables(settings, { stage, digest, ...site });
}

/**
 * Makes a version with the image and the stage's settings of today. No visitor gets it yet.
 *
 * The image and the variables are two changes, and another release can come between them. So each
 * step names the revision that the one before left: of two releases at once, one stops.
 */
async function publish(account: string, stage: string, digest: string) {
  const FunctionName = stackName(stage);
  const Variables = await readVariables(stage, digest);
  // Also waits for an update that a stopped release left running
  const read = async () => {
    await waitUntilFunctionUpdated(waiting, { FunctionName });
    return lambda.send(new GetFunctionConfigurationCommand({ FunctionName }));
  };
  const hasVariables = (now: FunctionConfiguration) =>
    isDeepStrictEqual(now.Environment?.Variables, Variables);

  let now = await read();
  if (!hasVariables(now)) {
    const { RevisionId } = now;
    await ifAlone(() =>
      lambda.send(
        new UpdateFunctionConfigurationCommand({
          FunctionName,
          Environment: { Variables },
          RevisionId,
        }),
      ),
    );
    now = await read();
    if (!hasVariables(now)) throw new AnotherRelease();
  }
  const { RevisionId } = now;
  await ifAlone(() =>
    lambda.send(
      new UpdateFunctionCodeCommand({
        FunctionName,
        ImageUri: imageUri(account, digest),
        RevisionId,
      }),
    ),
  );
  now = await read();
  const CodeSha256 = digest.slice("sha256:".length);
  if (!hasVariables(now) || now.CodeSha256 !== CodeSha256) {
    throw new AnotherRelease();
  }
  const { RevisionId: checked } = now;
  const { Version: version } = await ifAlone(() =>
    lambda.send(
      new PublishVersionCommand({
        FunctionName,
        CodeSha256,
        RevisionId: checked,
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
  originSecret?: string,
): Promise<Answer> {
  const { Payload, FunctionError } = await lambda.send(
    new InvokeCommand({
      FunctionName,
      Qualifier,
      Payload: JSON.stringify(healthEvent(originSecret)),
    }),
  );
  const text = Payload?.transformToString() ?? "";
  return FunctionError
    ? { problem: `${FunctionError} ${text.slice(0, 300)}` }
    : readStreamed(text);
}

/** Gives visitors another version of a stage, see switch.ts. */
async function switchTo(
  stage: string,
  live: Live,
  next: { version: string; history: string[] },
) {
  const FunctionName = stackName(stage);
  const { address, cloudFront } = await readStage(stage);
  // The version's own, because that is the one it asks for
  const { variables } = await readVersion(FunctionName, next.version);
  const check = () =>
    checkVersion((secret) => askVersion(FunctionName, next.version, secret), {
      cloudFront,
      originSecret: variables.ORIGIN_SECRET,
    });
  // With the revision, AWS refuses when somebody else moved it since
  let revision = live.revision;
  const move = async (FunctionVersion: string, Description: string) => {
    const moved = await ifAlone(() =>
      lambda.send(
        new UpdateAliasCommand({
          FunctionName,
          Name,
          FunctionVersion,
          Description,
          RevisionId: revision,
        }),
      ),
    );
    revision = moved.RevisionId;
  };
  // Shorter, because visitors get it already. The check before has woken the database. For half a
  // second the address can still give the old version, so a few good answers are not enough
  const askVisitors = () =>
    waitUntilHealthy(() => askAddress(address), { seconds: 30, inARow: 6 });
  await switchVersion(live.version, next.version, {
    checkVersion: () => step(`Check version ${next.version}`, check),
    move: () =>
      step(`Switch to version ${next.version}`, () =>
        move(next.version, writeHistory(next.history)),
      ),
    checkAddress: () => step("Check the address", askVisitors),
    putBack: () =>
      step(`Put version ${live.version} back`, async () => {
        await move(live.version, live.description);
        // The version a stage is created with never answers
        if (live.history) await askVisitors();
      }),
  });
  return address;
}

/** Runs an image on a stage: first its migrations, then the app. */
export async function release(account: string, stage: string, wanted: string) {
  const digest = checkDigest(wanted);
  const { host } = await readStage(stage);
  const live = await readLive(stage);
  // Only to stop here, before the migrations, when a setting is missing. `publish` reads them again
  await readVariables(stage, digest);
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
  addSummary(`**${stage}** runs \`${digest}\`\n\n${address}`);
  setOutput("url", address);
}

/**
 * Says which image a stage runs now. Also to the next job of a workflow, which releases it to another
 * stage: so no role has to read the stage of another one, whose function shows its secrets.
 */
export async function showRunning(stage: string) {
  await readStage(stage);
  const { history, digest } = await readLive(stage);
  if (!history) throw new Error(`${stage} runs nothing yet`);
  console.log(`${stage} runs ${digest}`);
  addSummary(`**${stage}** runs \`${digest}\``);
  setOutput("digest", digest);
  return digest;
}

/** Runs on one stage the image that another one runs now. */
export async function promote(account: string, from: string, to: string) {
  if (from === to) throw new Error("Give two different stages");
  await release(account, to, await showRunning(from));
}

/**
 * Puts the image from before back. The database stays as it is. Its version has the settings of its
 * own release, and if those would open the stage again, the same image gets a new one.
 */
export async function back(account: string, stage: string) {
  const site = await readStage(stage);
  const live = await readLive(stage);
  const next = stepBack(live.history);
  const { digest, variables } = await readVersion(
    stackName(stage),
    next.version,
  );
  if (!fitsSite(variables, site, await readStageSettings(stage))) {
    console.log(
      `Version ${next.version} doesn't have CloudFront's settings, so its image gets a version with today's.`,
    );
    next.version = await step("Make a version of the function", () =>
      publish(account, stage, digest),
    );
  }
  const address = await switchTo(stage, live, next);
  console.log(`${stage} runs ${digest} again\n${address}`);
}
