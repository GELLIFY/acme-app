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
  return stackPrefix + stage;
}

export const isProtected = (stage: string) => protectedStages.includes(stage);

/** Where the settings and secrets of a stage are in Parameter Store. */
export const settingsPath = (stage: string) => `/${stackName(stage)}`;

/** The registry for the images of every stage. Another one is only for trying changes to it. */
export const registryName = (env = process.env) =>
  env.STAGE_REGISTRY || `${project}-images`;

export const registryHost = (account: string) =>
  `${account}.dkr.ecr.${region}.amazonaws.com`;

/** The tags of a stage, or without one those of what the stages share. */
export function tagsFor(stage?: string, env = process.env) {
  const tags: Record<string, string> = { project };
  if (stage) tags.stage = stage;
  for (const pair of env.STAGE_TAGS?.split(",") ?? []) {
    const [key, value, ...rest] = pair.split("=");
    if (!key || !value || rest.length > 0) {
      throw new Error(`STAGE_TAGS must look like key=value,key=value`);
    }
    // The commands find a stage by these two
    if (key in tags) throw new Error(`STAGE_TAGS can't change "${key}"`);
    tags[key] = value;
  }
  return Object.entries(tags).map(([Key, Value]) => ({ Key, Value }));
}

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
