import { appendFileSync } from "node:fs";
import {
  CloudFormationClient,
  DescribeStacksCommand,
} from "@aws-sdk/client-cloudformation";
import { LambdaClient } from "@aws-sdk/client-lambda";
import { GetObjectCommand, NoSuchKey, S3Client } from "@aws-sdk/client-s3";
import {
  GetParametersByPathCommand,
  type Parameter,
  SSMClient,
} from "@aws-sdk/client-ssm";

/** Names everything on AWS. `pnpm init:project` replaces it. */
export const project = "acme-app";
export const region = "eu-central-1";

export const cfn = new CloudFormationClient({ region });
export const lambda = new LambdaClient({ region });
export const s3 = new S3Client({ region });
export const ssm = new SSMClient({ region });

export const productionFunction = `${project}-production`;
export const previewFunction = (slot: string) => `${project}-preview-${slot}`;

/** The addresses and names of the shared setup, see infra/template.yaml. */
export async function readSetup() {
  const { Stacks } = await cfn.send(
    new DescribeStacksCommand({ StackName: project }),
  );
  const values = Object.fromEntries(
    (Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]),
  );
  const get = (key: string) => {
    const value = values[key];
    if (!value) throw new Error(`The AWS setup has no ${key}. Run "setup".`);
    return value;
  };
  return {
    previewBucket: get("PreviewBucket"),
    previewBucketDomain: get("PreviewBucketDomain"),
    previewRoleArn: get("PreviewRoleArn"),
    previewHeaders: get("PreviewHeaders"),
    filesAccess: get("FilesAccess"),
    edgeArn: get("EdgeArn"),
    productionBucket: get("ProductionBucket"),
    productionSite: get("ProductionSite"),
    productionDatabase: get("ProductionDatabase"),
  };
}

/** The settings and secrets of a stage, from Parameter Store: /acme-app/<stage>/<NAME>. */
export async function readSettings(stage: "preview" | "production") {
  const settings: Record<string, string> = {};
  let NextToken: string | undefined;
  do {
    const page: { Parameters?: Parameter[]; NextToken?: string } =
      await ssm.send(
        new GetParametersByPathCommand({
          Path: `/${project}/${stage}`,
          WithDecryption: true,
          NextToken,
        }),
      );
    for (const { Name, Value } of page.Parameters ?? []) {
      const name = Name?.split("/").at(-1);
      if (name && Value) settings[name] = Value;
    }
    NextToken = page.NextToken;
  } while (NextToken);

  return {
    // Without a place to send it, making telemetry would only cost time
    ...(!settings.OTEL_EXPORTER_OTLP_ENDPOINT && { OTEL_SDK_DISABLED: "true" }),
    // The app wants a value. Emails fail until there is a real one
    RESEND_API_KEY: "not-set",
    ...settings,
  };
}

/** The text of a file, or undefined when there is none. */
export async function readText(Bucket: string, Key: string) {
  try {
    const { Body } = await s3.send(new GetObjectCommand({ Bucket, Key }));
    return await Body?.transformToString();
  } catch (error) {
    if (error instanceof NoSuchKey) return undefined;
    throw error;
  }
}

export const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Lambda refuses a change while another one runs, such as the pool's during a deploy. */
export async function retryWhileBusy<T>(change: () => Promise<T>): Promise<T> {
  const giveUp = Date.now() + 60_000;
  for (;;) {
    try {
      return await change();
    } catch (error) {
      const busy =
        error instanceof Error && error.name === "ResourceConflictException";
      if (!busy || Date.now() > giveUp) throw error;
      await sleep(1000);
    }
  }
}

/** Runs a step and prints how long it took. */
export async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  const from = performance.now();
  const result = await run();
  const took = ((performance.now() - from) / 1000).toFixed(1);
  console.log(`${took.padStart(7)} s  ${name}`);
  return result;
}

/** Adds text to the page of a GitHub workflow's run. Anywhere else it does nothing. */
export function addSummary(markdown: string) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${markdown}\n`);
}

/** Hands a value to the next steps of a GitHub workflow. */
export function setOutput(name: string, value: string) {
  const file = process.env.GITHUB_OUTPUT;
  if (file) appendFileSync(file, `${name}=${value}\n`);
}
