import { randomBytes } from "node:crypto";
import {
  DeleteParametersCommand,
  ListTagsForResourceCommand,
  paginateGetParametersByPath,
  PutParameterCommand,
} from "@aws-sdk/client-ssm";
import { ssm } from "./shared";
import { databaseUrl } from "./stage-database";
import { settingsPath, tagsFor } from "./stage-names";

/** The settings and secrets of a stage, from Parameter Store. */
export async function readStageSettings(stage: string) {
  const settings: Record<string, string> = {};
  for await (const page of paginateGetParametersByPath(
    { client: ssm },
    { Path: settingsPath(stage), WithDecryption: true },
  )) {
    for (const { Name, Value } of page.Parameters ?? []) {
      const name = Name?.split("/").at(-1);
      if (name && Value) settings[name] = Value;
    }
  }
  return settings;
}

/**
 * The secrets a stage still needs, made up once and never shown, and the one for CloudFront. That one
 * each time, so that CloudFront also gets a secret that somebody changed by hand.
 */
export function planSecrets(
  settings: Record<string, string>,
  { cloudFront }: { cloudFront: boolean },
) {
  const names = [
    "BETTER_AUTH_SECRET",
    ...(cloudFront ? ["ORIGIN_SECRET"] : []),
  ];
  const created: Record<string, string> = Object.fromEntries(
    names
      .filter((name) => !settings[name])
      .map((name) => [name, randomBytes(32).toString("hex")]),
  );
  const originSecret = cloudFront
    ? (settings.ORIGIN_SECRET ?? created.ORIGIN_SECRET)
    : undefined;
  return { created, originSecret };
}

/** Fails when it exists already, so it can't replace one in use. */
export const createSecret = (stage: string, name: string, Value: string) =>
  ssm.send(
    new PutParameterCommand({
      Name: `${settingsPath(stage)}/${name}`,
      Value,
      Type: "SecureString",
      Tags: tagsFor(stage),
    }),
  );

/** The tags of each setting. One that a person added may have none. */
export const readSettingTags = (stage: string, names: string[]) =>
  Promise.all(
    names.map(async (name) => {
      const ResourceId = `${settingsPath(stage)}/${name}`;
      const { TagList } = await ssm.send(
        new ListTagsForResourceCommand({
          ResourceType: "Parameter",
          ResourceId,
        }),
      );
      return TagList ?? [];
    }),
  );

export async function deleteSettings(stage: string, names: string[]) {
  const all = names.map((name) => `${settingsPath(stage)}/${name}`);
  // AWS takes ten at a time
  while (all.length > 0) {
    await ssm.send(new DeleteParametersCommand({ Names: all.splice(0, 10) }));
  }
}

/** What the stack of a stage tells: the address visitors use, and whether it is CloudFront's. */
export type Site = { address: string; cloudFront: boolean };

/**
 * Everything the app gets on a stage. What the release knows wins over Parameter Store. Stops when
 * CloudFront's secret is missing, because without it the app would answer to everyone, and when it is
 * there without CloudFront, because then nobody would send it and the app would answer to no one.
 */
export function appVariables(
  settings: Record<string, string>,
  known: Site & { stage: string; digest: string; host: string },
): Record<string, string> {
  if (known.cloudFront && !settings.ORIGIN_SECRET) {
    throw new Error(
      `The stage ${known.stage} has CloudFront, but Parameter Store has no ORIGIN_SECRET for it. Run "up" again`,
    );
  }
  if (!known.cloudFront && settings.ORIGIN_SECRET) {
    throw new Error(
      `Parameter Store has an ORIGIN_SECRET for the stage ${known.stage}, which has no CloudFront to send it. Run "up" with --cloudfront, or delete it`,
    );
  }
  return {
    // Without a place to send it, making telemetry would only cost time
    ...(!settings.OTEL_EXPORTER_OTLP_ENDPOINT && { OTEL_SDK_DISABLED: "true" }),
    // The app wants a value. Emails fail until there is a real one
    RESEND_API_KEY: "not-set",
    // To the app every connection is the adapter's. CloudFront writes the visitor in the first header,
    // see infra/stage.yaml. Without it the adapter writes in the second who called the function's
    // address. Both write over what a caller sent
    TRUST_PROXY: known.cloudFront
      ? "x-viewer-ip"
      : "x-amzn-request-context:http.sourceIp",
    ...settings,
    APP_ENV: known.stage,
    RELEASE: known.digest.slice(0, "sha256:".length + 12),
    BETTER_AUTH_URL: known.address,
    DATABASE_URL: databaseUrl(known.host),
    DB_AUTH: "aws-iam",
  };
}

/**
 * Whether a version of the function can stand behind the stage's CloudFront. One made before it can't:
 * it answers to everyone, and accepts sign-ins only at the old address. Nor can one with another secret.
 */
export const fitsSite = (
  variables: Record<string, string>,
  { address, cloudFront }: Site,
  settings: Record<string, string>,
) =>
  !cloudFront ||
  (variables.BETTER_AUTH_URL === address &&
    variables.ORIGIN_SECRET === settings.ORIGIN_SECRET);
