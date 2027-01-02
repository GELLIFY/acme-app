import type { Parameter, Stack, Tag } from "@aws-sdk/client-cloudformation";
import { project, region } from "./shared";

// What everything of a stage is called on AWS. "-stage-" keeps a stage called "production" apart
// from the production of infra/template.yaml, and every stage apart from the previews.

const stackPrefix = `${project}-stage-`;

/** Stages that `down` doesn't delete just because somebody says yes. */
const protectedStages = ["production", "staging"];

/**
 * Names the stack, the function, the database and the log group of a stage. They are unique in the
 * account, and the database is the strictest: lowercase, no double dash, none at the end.
 */
export function stackName(stage: string) {
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(stage) || stage.length > 20) {
    throw new Error(
      `"${stage}" can't be a stage. Use at most 20 lowercase letters, numbers and single dashes, such as staging`,
    );
  }
  // Kept for registries, so that a stage and a registry never share a name
  if (/(^|-)images$/.test(stage)) {
    throw new Error(`A stage can't end with "images": "${stage}"`);
  }
  return stackPrefix + stage;
}

export const isProtected = (stage: string) => protectedStages.includes(stage);

/** Where the settings and secrets of a stage are in Parameter Store. */
export const settingsPath = (stage: string) => `/${stackName(stage)}`;

/**
 * The registry for the images of every stage, and its stack. Another one is only for trying changes
 * to it. The ending keeps it apart from every stage and from the stack of infra/template.yaml.
 */
export function registryName(env = process.env, own = project) {
  const name = env.STAGE_REGISTRY || `${own}-images`;
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*-images$/.test(name) || name === own) {
    throw new Error(
      `STAGE_REGISTRY can't be "${name}". It has to end with -images, in lowercase letters, numbers and single dashes`,
    );
  }
  return name;
}

/** Stands for the stack of infra/nightly.yaml where the others have the name of their stage. */
export const nightly = Symbol("nightly");

/** What a stack is for: a stage, or the nightly trial. Without either it is the registry. */
export type Purpose = string | typeof nightly;

/** "-nightly" keeps it apart from every stage, and so from what the role in it may change. */
export const nameOf = (purpose?: Purpose) =>
  purpose === undefined
    ? registryName()
    : purpose === nightly
      ? `${project}-nightly`
      : stackName(purpose as string);

export const registryHost = (account: string) =>
  `${account}.dkr.ecr.${region}.amazonaws.com`;

/** What says that a stack of this project is for this purpose. */
const ownTags = (purpose?: Purpose): Record<string, string> =>
  purpose === undefined
    ? { project, kind: "registry" }
    : purpose === nightly
      ? { project, kind: "nightly" }
      : { project, kind: "stage", stage: purpose as string };

/**
 * Whether these commands made a stack for this very purpose. The name alone doesn't say it: another
 * project, or production, can have a stack with the same one.
 */
export const isOurs = (tags: Tag[] | undefined, purpose?: Purpose) =>
  Object.entries(ownTags(purpose)).every(([key, value]) =>
    tags?.some((tag) => tag.Key === key && tag.Value === value),
  );

/** Stops before anything touches a stack that isn't ours. Without a stack there is nothing to check. */
export function checkOurs(
  stack: { Tags?: Tag[] } | undefined,
  purpose?: Purpose,
) {
  if (!stack || isOurs(stack.Tags, purpose)) return;
  const wanted = Object.entries(ownTags(purpose)).map((pair) => pair.join("="));
  throw new Error(
    `AWS has a stack ${nameOf(purpose)} that these commands didn't make for this: it doesn't have the tags ${wanted.join(", ")}. Nothing changed`,
  );
}

/** The tags of a stack, and of what it makes. */
export function tagsFor(purpose?: Purpose, env = process.env) {
  const tags = ownTags(purpose);
  for (const pair of env.STAGE_TAGS?.split(",") ?? []) {
    const [key, value, ...rest] = pair.split("=");
    if (!key || !value || rest.length > 0) {
      throw new Error(`STAGE_TAGS must look like key=value,key=value`);
    }
    // The commands know what is theirs by these
    if (key in tags) throw new Error(`STAGE_TAGS can't change "${key}"`);
    tags[key] = value;
  }
  return Object.entries(tags).map(([Key, Value]) => ({ Key, Value }));
}

/**
 * What a change gives to infra/stage.yaml. Everything it doesn't name stays as the stack has it:
 * left out, AWS would put back the default of the template, and delete the role for GitHub.
 */
export const stageParameters = (
  stack: Stack | undefined,
  change: Record<string, string>,
): Parameter[] => [
  ...(stack?.Parameters ?? [])
    .filter(({ ParameterKey = "" }) => !(ParameterKey in change))
    .map(({ ParameterKey }) => ({ ParameterKey, UsePreviousValue: true })),
  ...Object.entries(change).map(([ParameterKey, ParameterValue]) => ({
    ParameterKey,
    ParameterValue,
  })),
];

/** A digest names one image forever. A tag could mean another image tomorrow. */
export function checkDigest(digest: string) {
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
    throw new Error(
      `"${digest}" is not a digest. Give the sha256:… that "push" printed`,
    );
  }
  return digest;
}

/** Throws unless the flags allow `down` to go on. It still asks for the name afterwards. */
export function checkDown(stage: string, flags: string[]) {
  const flag = `--even-${stage}`;
  if (isProtected(stage) && !flags.includes(flag)) {
    throw new Error(
      `${stage} is protected. To delete it with all its data, add ${flag}`,
    );
  }
}

/** Whether `down` can go on without asking. The protected ones always ask. */
export const isSure = (stage: string, flags: string[]) =>
  flags.includes("--yes") && !isProtected(stage);
