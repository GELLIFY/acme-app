import { spawnSync } from "node:child_process";
import type { Tag } from "@aws-sdk/client-cloudformation";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import {
  createRegistry,
  docker,
  loadImage,
  platform,
  pushImage,
} from "./images";
import {
  checkNothingLeft,
  findLeftovers,
  type Place,
  trialTag,
  withoutAccount,
} from "./leftovers";
import { nightlyBoundary } from "./nightly";
import {
  checkOwner,
  deleteRegistry,
  ownerTag,
  ownRepository,
} from "./remove-registry";
import { addSummary, region } from "./shared";
import {
  deleteEmptyStack,
  findStack,
  findWaitingChanges,
  output,
} from "./stack";
import { registryHost, stackName } from "./stage-names";
import { back, readLive, readStage, release } from "./stage-release";
import { readSettingTags, readStageSettings } from "./stage-settings";
import { down, up } from "./stages";
import { checkTrial, list, runTrial, type Steps, timeTable } from "./trial";
import {
  checkClosed,
  checkSignIn,
  checkSite,
  newVisitor,
  signUp,
} from "./trial-checks";

/** A registry of the trial's own. The name starts like the stage's, so the same role reaches both. */
export const trialRegistry = (stage: string) => `${stackName(stage)}-images`;

/**
 * What every command of the trial finds in the environment: its own registry, and the tags that say
 * whose the trial is. Tags that are there already stay.
 */
export function trialEnvironment(
  stage: string,
  repo: string,
  env: Record<string, string | undefined> = process.env,
) {
  const registry = trialRegistry(stage);
  if (env.STAGE_REGISTRY && env.STAGE_REGISTRY !== registry) {
    throw new Error(
      `A trial has a registry of its own, ${registry}. Take STAGE_REGISTRY=${env.STAGE_REGISTRY} away`,
    );
  }
  const own = [`${trialTag}=${stage}`, `${ownerTag}=${repo}`];
  return {
    STAGE_REGISTRY: registry,
    STAGE_TAGS: [env.STAGE_TAGS, ...own].filter(Boolean).join(","),
  };
}

/** Stops unless a trial of this repository made it. */
export function checkTrialTags(
  what: string,
  tags: Tag[] | undefined,
  { stage, repo }: { stage: string; repo: string },
) {
  const isTrial = tags?.some(
    ({ Key, Value }) => Key === trialTag && Value === stage,
  );
  if (!checkOwner(what, tags, repo) || !isTrial) {
    throw new Error(
      `${what} is there, and no trial made it. Nothing changed. Choose another name`,
    );
  }
}

/**
 * What is there under the trial's names, once it is sure that a trial of this repository made it. The
 * name alone doesn't say whose it is.
 */
async function findOwn({ stage, registry }: Place, repo: string) {
  const check = (what: string, tags?: Tag[]) =>
    checkTrialTags(what, tags, { stage, repo });
  const stageStack = await findStack(stage);
  const registryStack = await findStack();
  const settings = Object.keys(await readStageSettings(stage));
  const ofStage = `The stage ${stage}`;
  const ofRegistry = `The registry ${registry}`;
  if (stageStack) check(ofStage, stageStack.Tags);
  if (registryStack) check(ofRegistry, registryStack.Tags);
  // Somebody may still be at the question of `up` or `push`
  for (const change of (await findWaitingChanges(stage)) ?? []) {
    check(ofStage, change.Tags);
  }
  for (const change of (await findWaitingChanges()) ?? []) {
    check(ofRegistry, change.Tags);
  }
  // With the stack, they are the stage's
  if (!stageStack) {
    for (const tags of await readSettingTags(stage, settings)) {
      check(`A setting of the stage ${stage}`, tags);
    }
  }
  return {
    hasStage: stageStack !== undefined || settings.length > 0,
    hasRegistry: registryStack !== undefined,
  };
}

/** The steps that remove something, or say what will be. Each looks first at whose it is. */
export const stepsOnOwn = (
  place: Place,
  repo: string,
  find = findLeftovers,
): Pick<Steps, "findEarlier" | "removeStage" | "removeRegistry"> => ({
  findEarlier: async () => {
    await findOwn(place, repo);
    const { byName, byTag } = await find(place);
    return [...byName, ...byTag];
  },
  removeStage: async () => {
    const { hasStage } = await findOwn(place, repo);
    if (hasStage) await down(place.stage, ["--yes"]);
    await deleteEmptyStack(place.stage);
  },
  removeRegistry: async () => {
    const { hasRegistry } = await findOwn(place, repo);
    if (hasRegistry) await deleteRegistry();
    await deleteEmptyStack();
  },
});

/**
 * What a visitor of the stage has to find after a release, and after going back. Without these a trial
 * would be green on a stage that doesn't work.
 */
export function checkRelease(
  stage: string,
  visitor = newVisitor(),
): Steps["check"] {
  let hasAccount = false;
  return async (digest) => {
    const live = await readLive(stage);
    if (live.digest !== digest) {
      throw new Error(`The stage runs ${live.digest}, and not ${digest}`);
    }
    const { address } = await readStage(stage);
    const own = output((await findStack(stage))!, "Address");
    await checkSite(address);
    await checkClosed(own.replace(/\/$/, ""));
    // Once. Later the same account has to be there still
    if (!hasAccount) await signUp(address, visitor);
    hasAccount = true;
    await checkSignIn(address, visitor);
    console.log(
      `It runs ${digest}. The site and a sign-in work, and the function's own address answers 403.`,
    );
  };
}

/** Docker on this machine. The last two flags would make it a list of images, which Lambda refuses. */
const build = (tag: string, from: string, input?: string) =>
  docker(
    [
      "build",
      `--platform=${platform}`,
      "--provenance=false",
      "--sbom=false",
      `--tag=${tag}`,
      "--quiet",
      from,
    ],
    { input },
  );

/** Takes the trial's images off this machine, and no other. */
function forgetImages(names: string[]) {
  for (const name of names) {
    const found = docker(
      [
        "image",
        "ls",
        "--digests",
        `--filter=reference=${name}`,
        "--format={{.Repository}} {{.Tag}} {{.Digest}}",
      ],
      { read: true },
    );
    const all = found
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [repository, tag, digest] = line.split(" ");
        return tag === "<none>"
          ? `${repository}@${digest}`
          : `${repository}:${tag}`;
      });
    if (all.length > 0) docker(["image", "rm", ...all], { quiet: true });
  }
}

/** Without a file it builds the commit that is checked out, so nothing else may be in the folder. */
function checkCommitted() {
  const git = spawnSync("git", ["status", "--porcelain"], { encoding: "utf8" });
  if (git.status !== 0 || git.stdout.trim()) {
    throw new Error(
      "A trial builds the commit it runs on, and there are changes that aren't committed",
    );
  }
}

/** Makes a stage, releases to it, goes back and removes everything. See trial.ts for the order. */
export async function trial(account: string, name: string, file?: string) {
  const stage = checkTrial(name);
  const repo = ownRepository();
  const environment = trialEnvironment(stage, repo);
  if (!file) checkCommitted();
  Object.assign(process.env, environment);

  const { Arn = "" } = await new STSClient({ region }).send(
    new GetCallerIdentityCommand({}),
  );
  const boundary = nightlyBoundary(account, Arn);
  const registry = environment.STAGE_REGISTRY;
  const place: Place = { stage, registry, isLimited: boundary !== undefined };
  const local = stackName(stage);
  const images = { first: `${local}:first`, second: `${local}:second` };

  const steps: Steps = {
    ...stepsOnOwn(place, repo),
    build: async () => {
      if (file) docker(["tag", loadImage(file), images.first]);
      else build(images.first, ".");
      // The same app with another digest. It runs nothing, so it needs no second build
      build(images.second, "-", `FROM ${images.first}\nLABEL trial=second\n`);
    },
    createRegistry: () => createRegistry(true),
    push: (image) => pushImage(account, images[image]),
    createStage: () =>
      up(account, stage, {
        yes: true,
        github: false,
        cloudFront: true,
        boundary,
      }),
    release: (digest) => release(account, stage, digest),
    check: checkRelease(stage),
    back: () => back(account, stage),
    checkNothingLeft: async () => {
      await checkNothingLeft(() => findLeftovers(place));
      console.log("Nothing is left, by name and by tag.");
    },
  };

  console.log(
    `Makes the stage ${local} and the registry ${registry} for ${repo}, and deletes both at the end.`,
  );
  const { times, problems } = await runTrial(steps, (line) =>
    console.log(withoutAccount(line)),
  );
  const reasons = problems.map(withoutAccount);
  const table = timeTable(times);
  const result = problems.length > 0 ? "failed" : "passed";
  console.log(`\nThe trial ${stage} ${result}.\n${table}`);
  addSummary(`The trial **${stage}** ${result}.\n\n${table}`);
  try {
    forgetImages([local, `${registryHost(account)}/${registry}`]);
  } catch {
    console.log(
      "Some of the trial's images are still in Docker on this machine.",
    );
  }
  if (reasons.length > 0) {
    addSummary(`\n\`\`\`\n${reasons.join("\n")}\n\`\`\``);
    throw new Error(`The trial failed:\n${list(reasons)}`);
  }
}
