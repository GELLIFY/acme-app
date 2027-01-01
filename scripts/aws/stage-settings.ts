import { randomBytes } from "node:crypto";
import {
  DeleteParametersCommand,
  paginateGetParametersByPath,
  PutParameterCommand,
} from "@aws-sdk/client-ssm";
import { ssm } from "./shared";
import { databaseUrl } from "./stage-database";
import { settingsPath, tagsFor } from "./stage-names";

/** Made up once per stage, and never shown. */
const secrets = ["BETTER_AUTH_SECRET"];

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

export const missingSecrets = (settings: Record<string, string>) =>
  secrets.filter((name) => !settings[name]);

/** Fails when it exists already, so it can't replace one in use. */
export const createSecret = (stage: string, name: string) =>
  ssm.send(
    new PutParameterCommand({
      Name: `${settingsPath(stage)}/${name}`,
      Value: randomBytes(32).toString("hex"),
      Type: "SecureString",
      Tags: tagsFor(stage),
    }),
  );

export async function deleteSettings(stage: string, names: string[]) {
  const all = names.map((name) => `${settingsPath(stage)}/${name}`);
  // AWS takes ten at a time
  while (all.length > 0) {
    await ssm.send(new DeleteParametersCommand({ Names: all.splice(0, 10) }));
  }
}

/** Everything the app gets on a stage. What the release knows wins over Parameter Store. */
export const appVariables = (
  settings: Record<string, string>,
  known: { stage: string; digest: string; address: string; host: string },
) => ({
  // Without a place to send it, making telemetry would only cost time
  ...(!settings.OTEL_EXPORTER_OTLP_ENDPOINT && { OTEL_SDK_DISABLED: "true" }),
  // The app wants a value. Emails fail until there is a real one
  RESEND_API_KEY: "not-set",
  // Nothing stands in front of a stage. To the app every connection is the adapter's, which writes
  // here who called the address, over what a caller sent
  TRUST_PROXY: "x-amzn-request-context:http.sourceIp",
  ...settings,
  APP_ENV: known.stage,
  RELEASE: known.digest.slice(0, "sha256:".length + 12),
  BETTER_AUTH_URL: known.address,
  DATABASE_URL: databaseUrl(known.host),
  DB_AUTH: "aws-iam",
});
