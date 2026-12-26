import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  CloudFrontClient,
  CreateDistributionWithTagsCommand,
  DeleteDistributionCommand,
  type DistributionSummary,
  GetDistributionConfigCommand,
  paginateListDistributions,
  UpdateDistributionCommand,
  waitUntilDistributionDeployed,
} from "@aws-sdk/client-cloudfront";
import {
  CloudWatchLogsClient,
  CreateLogGroupCommand,
  DeleteLogGroupCommand,
  PutRetentionPolicyCommand,
} from "@aws-sdk/client-cloudwatch-logs";
import {
  CreateClusterCommand,
  DeleteClusterCommand,
  DSQLClient,
  GetClusterCommand,
  paginateListClusters,
  waitUntilClusterActive,
} from "@aws-sdk/client-dsql";
import {
  AddPermissionCommand,
  CreateAliasCommand,
  CreateFunctionCommand,
  CreateFunctionUrlConfigCommand,
  DeleteFunctionCommand,
  GetFunctionConfigurationCommand,
  paginateListFunctions,
  PublishVersionCommand,
  UpdateFunctionConfigurationCommand,
  waitUntilFunctionActive,
} from "@aws-sdk/client-lambda";
import {
  DeleteObjectsCommand,
  paginateListObjectsV2,
} from "@aws-sdk/client-s3";
import { hashPassword } from "better-auth/crypto";
import { account, user } from "@/server/db/schema/auth-schema";
import { todoTable } from "@/server/db/schema/todos";
import { hasNewMigrations, runMigrations, withDatabase } from "./database";
import {
  claim,
  forgetSlot,
  readClaims,
  readSlots,
  releaseClaim,
  saveSlot,
  type Slot,
} from "./registry";
import { putFile } from "./release";
import {
  lambda,
  previewFunction,
  project,
  readSettings,
  readSetup,
  region,
  retryWhileBusy,
  s3,
  step,
} from "./shared";

/** Environments kept ready for the next PRs. */
const spares = 1;

const cloudfront = new CloudFrontClient({ region });
const dsql = new DSQLClient({ region });
const logs = new CloudWatchLogsClient({ region });

type Setup = Awaited<ReturnType<typeof readSetup>>;

const tags = { project, stage: "preview" };
const logGroup = (slot: string) => `/${project}/preview/${slot}`;
const functionPrefix = previewFunction("");
const addressPrefix = `${project} preview `;

/** For removals: something already gone, or never created, is fine. */
async function ignoreMissing(removal: Promise<unknown>) {
  try {
    await removal;
  } catch (error) {
    const missing =
      error instanceof Error && error.name === "ResourceNotFoundException";
    if (!missing) throw error;
  }
}

// ---------------------------------------------------------------- create

async function createDatabase(slot: string) {
  const { identifier } = await dsql.send(
    new CreateClusterCommand({
      deletionProtectionEnabled: false,
      tags: { ...tags, slot, Name: `${project}-preview-${slot}` },
    }),
  );
  await waitUntilClusterActive(
    { client: dsql, minDelay: 1, maxDelay: 2, maxWaitTime: 300 },
    { identifier },
  );
  const host = `${identifier}.dsql.${region}.on.aws`;
  await runMigrations(host, "preview");
  await addTestData(host);
  return host;
}

/** The same user as `pnpm db:seed` makes: dev@example.com, password "password". */
const addTestData = (host: string) =>
  withDatabase(host, async (db) => {
    const [owner] = await db
      .insert(user)
      .values({ email: "dev@example.com", name: "Dev User" })
      .returning({ id: user.id });
    if (!owner) throw new Error("No user created");
    await db.insert(account).values({
      userId: owner.id,
      providerId: "credential",
      accountId: owner.id,
      password: await hashPassword("password"),
    });
    await db.insert(todoTable).values(
      Array.from({ length: 5 }, (_, i) => ({
        text: `Todo ${i + 1}`,
        userId: owner.id,
      })),
    );
  });

/** A function has to have some code. Nobody sees this: the first deploy replaces it. */
function placeholderCode() {
  const folder = mkdtempSync(join(tmpdir(), "slot-"));
  const zip = join(folder, "code.zip");
  const file = join(folder, "index.mjs");
  writeFileSync(
    file,
    "export const handler = async () => ({ statusCode: 503 });",
  );
  const { status } = spawnSync("zip", ["-qj", zip, file]);
  if (status !== 0) throw new Error("zip failed");
  return readFileSync(zip);
}

/** The function, its address on Lambda, and its log group. */
async function createApi(
  slot: string,
  setup: Setup,
  variables: Record<string, string>,
) {
  const logGroupName = logGroup(slot);
  await logs.send(new CreateLogGroupCommand({ logGroupName, tags }));
  await logs.send(
    new PutRetentionPolicyCommand({ logGroupName, retentionInDays: 14 }),
  );

  const name = { FunctionName: previewFunction(slot) };
  await lambda.send(
    new CreateFunctionCommand({
      ...name,
      Runtime: "nodejs24.x",
      Architectures: ["arm64"],
      Handler: "index.handler",
      Role: setup.previewRoleArn,
      MemorySize: 1024,
      Timeout: 30,
      LoggingConfig: { LogGroup: logGroupName },
      Code: { ZipFile: placeholderCode() },
      Environment: { Variables: variables },
      Tags: tags,
    }),
  );
  await waitUntilFunctionActive(
    { client: lambda, minDelay: 1, maxDelay: 1, maxWaitTime: 120 },
    name,
  );
  const { Version } = await lambda.send(new PublishVersionCommand(name));
  await lambda.send(
    new CreateAliasCommand({ ...name, Name: "live", FunctionVersion: Version }),
  );
  const alias = { ...name, Qualifier: "live" };
  const { FunctionUrl } = await lambda.send(
    new CreateFunctionUrlConfigCommand({
      ...alias,
      AuthType: "NONE",
      // What src/server/lambda.ts is written for
      InvokeMode: "RESPONSE_STREAM",
    }),
  );
  // Open to anyone on purpose: the app itself refuses requests without CloudFront's secret
  await lambda.send(
    new AddPermissionCommand({
      ...alias,
      StatementId: "url",
      Action: "lambda:InvokeFunctionUrl",
      Principal: "*",
      FunctionUrlAuthType: "NONE",
    }),
  );
  await lambda.send(
    new AddPermissionCommand({
      ...alias,
      StatementId: "invoke",
      Action: "lambda:InvokeFunction",
      Principal: "*",
      InvokedViaFunctionUrl: true,
    }),
  );
  if (!FunctionUrl) throw new Error("The function has no address");
  return new URL(FunctionUrl).hostname;
}

/** The public address. The same as Distribution in infra/template.yaml, for one preview. */
async function createAddress(
  slot: string,
  setup: Setup,
  apiHost: string,
  originSecret: string,
) {
  const functions = {
    Quantity: 1,
    Items: [
      { EventType: "viewer-request" as const, FunctionARN: setup.edgeArn },
    ],
  };
  const { Distribution } = await cloudfront.send(
    new CreateDistributionWithTagsCommand({
      DistributionConfigWithTags: {
        Tags: {
          Items: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
        },
        DistributionConfig: {
          CallerReference: `${project}-${slot}`,
          // How the pool finds it again, because it has no name
          Comment: addressPrefix + slot,
          Enabled: true,
          HttpVersion: "http2and3",
          PriceClass: "PriceClass_100",
          Origins: {
            Quantity: 2,
            Items: [
              {
                Id: "files",
                DomainName: setup.previewBucketDomain,
                OriginPath: `/${slot}`,
                OriginAccessControlId: setup.filesAccess,
                S3OriginConfig: { OriginAccessIdentity: "" },
              },
              {
                Id: "api",
                DomainName: apiHost,
                CustomOriginConfig: {
                  HTTPPort: 80,
                  HTTPSPort: 443,
                  OriginProtocolPolicy: "https-only",
                  OriginSslProtocols: { Quantity: 1, Items: ["TLSv1.2"] },
                },
                CustomHeaders: {
                  Quantity: 1,
                  Items: [
                    {
                      HeaderName: "x-origin-secret",
                      HeaderValue: originSecret,
                    },
                  ],
                },
              },
            ],
          },
          DefaultCacheBehavior: {
            TargetOriginId: "files",
            ViewerProtocolPolicy: "redirect-to-https",
            Compress: true,
            CachePolicyId: "658327ea-f89d-4fab-a63d-7e88639e58f6", // CachingOptimized
            ResponseHeadersPolicyId: setup.previewHeaders,
            FunctionAssociations: functions,
          },
          CacheBehaviors: {
            Quantity: 1,
            Items: [
              {
                PathPattern: "/api/*",
                TargetOriginId: "api",
                ViewerProtocolPolicy: "https-only",
                AllowedMethods: {
                  Quantity: 7,
                  Items: [
                    "GET",
                    "HEAD",
                    "OPTIONS",
                    "PUT",
                    "POST",
                    "PATCH",
                    "DELETE",
                  ],
                },
                CachePolicyId: "4135ea2d-6df8-44a3-9df3-4b5a84be39ad", // CachingDisabled
                OriginRequestPolicyId: "b689b0a8-53d0-40ab-baf2-68738e2966ac", // AllViewerExceptHostHeader
                FunctionAssociations: functions,
              },
            ],
          },
        },
      },
    }),
  );
  const { Id, DomainName } = Distribution ?? {};
  if (!Id || !DomainName) throw new Error("CloudFront returned no address");
  await waitUntilDistributionDeployed(
    { client: cloudfront, minDelay: 5, maxDelay: 10, maxWaitTime: 1200 },
    { Id },
  );
  return `https://${DomainName}`;
}

async function createSlot(setup: Setup) {
  const name = `slot-${randomBytes(4).toString("hex")}`;
  const originSecret = randomBytes(32).toString("hex");
  const variables = {
    // Made up here, so a preview's sessions and address are worth nothing elsewhere
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    ...(await readSettings("preview")),
    ORIGIN_SECRET: originSecret,
  };
  const [databaseHost, site] = await Promise.all([
    step("Create a database with its tables", () => createDatabase(name)),
    step("Create an address", async () => {
      // Without a page CloudFront would remember the error for some seconds
      await putFile(
        { bucket: setup.previewBucket, folder: `${name}/` },
        "index.html",
        "<!doctype html><title>Waiting for the first deploy</title>",
      );
      const apiHost = await createApi(name, setup, variables);
      return createAddress(name, setup, apiHost, originSecret);
    }),
  ]);
  // Last, because from here on a PR can take it
  await saveSlot(setup.previewBucket, { name, site, databaseHost });
  console.log(`${name} is ready`);
}

// ---------------------------------------------------------------- delete

/** Everything on AWS that belongs to a preview, by slot, finished or not. */
async function findResources() {
  const databases = new Map<string, string>();
  for await (const page of paginateListClusters({ client: dsql }, {})) {
    for (const { identifier } of page.clusters ?? []) {
      const cluster = await dsql.send(new GetClusterCommand({ identifier }));
      const { tags: own = {}, status } = cluster;
      const isOurs = own.project === project && own.stage === "preview";
      const isGone = status === "DELETING" || status === "DELETED";
      if (isOurs && !isGone && own.slot && identifier) {
        databases.set(own.slot, identifier);
      }
    }
  }

  const functions = new Set<string>();
  for await (const page of paginateListFunctions({ client: lambda }, {})) {
    for (const { FunctionName } of page.Functions ?? []) {
      if (FunctionName?.startsWith(functionPrefix)) {
        functions.add(FunctionName.slice(functionPrefix.length));
      }
    }
  }

  const addresses = new Map<string, DistributionSummary>();
  for await (const page of paginateListDistributions(
    { client: cloudfront },
    {},
  )) {
    for (const item of page.DistributionList?.Items ?? []) {
      if (item.Comment?.startsWith(addressPrefix)) {
        addresses.set(item.Comment.slice(addressPrefix.length), item);
      }
    }
  }
  return { databases, functions, addresses };
}

/**
 * CloudFront deletes an address only after it was off for some minutes, so this turns it off, and
 * a later run of the pool deletes it.
 */
async function removeAddress({ Id, Status }: DistributionSummary) {
  const { DistributionConfig, ETag } = await cloudfront.send(
    new GetDistributionConfigCommand({ Id }),
  );
  if (DistributionConfig?.Enabled) {
    await cloudfront.send(
      new UpdateDistributionCommand({
        Id,
        IfMatch: ETag,
        DistributionConfig: { ...DistributionConfig, Enabled: false },
      }),
    );
  } else if (Status === "Deployed") {
    await cloudfront.send(new DeleteDistributionCommand({ Id, IfMatch: ETag }));
  }
}

async function removeFiles(Bucket: string, Prefix: string) {
  for await (const page of paginateListObjectsV2(
    { client: s3 },
    { Bucket, Prefix },
  )) {
    const Objects = (page.Contents ?? []).map(({ Key }) => ({ Key }));
    if (Objects.length === 0) continue;
    const { Errors } = await s3.send(
      new DeleteObjectsCommand({ Bucket, Delete: { Objects } }),
    );
    if (Errors?.length) throw new Error(`Files of ${Prefix} were not deleted`);
  }
}

/** Deletes the environments that `keep` doesn't name, and what failed runs left behind. */
async function removeOthers(bucket: string, keep: Set<string>) {
  const { databases, functions, addresses } = await findResources();
  const known = (await readSlots(bucket)).map(({ name }) => name);
  const slots = new Set([
    ...known,
    ...databases.keys(),
    ...functions,
    ...addresses.keys(),
  ]);
  for (const slot of slots) {
    if (keep.has(slot)) continue;
    // The files of an empty name would be all files
    if (!/^slot-[0-9a-f]{8}$/.test(slot)) {
      throw new Error(`"${slot}" is not the name of a preview environment`);
    }
    await step(`Remove ${slot}`, async () => {
      // First, so no PR takes it now
      await forgetSlot(bucket, slot);
      const identifier = databases.get(slot);
      const address = addresses.get(slot);
      await Promise.all([
        address && removeAddress(address),
        identifier &&
          ignoreMissing(dsql.send(new DeleteClusterCommand({ identifier }))),
        ignoreMissing(
          lambda.send(
            new DeleteFunctionCommand({ FunctionName: previewFunction(slot) }),
          ),
        ),
        ignoreMissing(
          logs.send(
            new DeleteLogGroupCommand({ logGroupName: logGroup(slot) }),
          ),
        ),
        removeFiles(bucket, `${slot}/`),
      ]);
      await releaseClaim(bucket, slot);
    });
  }
}

// ---------------------------------------------------------------- keep in order

async function readOpenPullRequests() {
  const { GITHUB_REPOSITORY: repository, GITHUB_TOKEN: token } = process.env;
  if (!repository || !token) {
    throw new Error("Set GITHUB_REPOSITORY and GITHUB_TOKEN, to read the PRs");
  }
  const open = new Set<string>();
  for (let page = 1; ; page++) {
    const response = await fetch(
      `https://api.github.com/repos/${repository}/pulls?state=open&per_page=100&page=${page}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    // Going on without the list would delete every environment
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    const list = (await response.json()) as { number: number }[];
    for (const { number } of list) open.add(String(number));
    if (list.length < 100) return open;
  }
}

/** Gives a preview the current values from Parameter Store. Its next deploy uses them. */
async function updateSettings(slot: string, settings: Record<string, string>) {
  const name = { FunctionName: previewFunction(slot) };
  const { Environment } = await lambda.send(
    new GetFunctionConfigurationCommand(name),
  );
  const current = Environment?.Variables ?? {};
  // Only these two were made up for it. Anything else that is no longer set has to go
  const { BETTER_AUTH_SECRET = "", ORIGIN_SECRET = "" } = current;
  const wanted = { BETTER_AUTH_SECRET, ...settings, ORIGIN_SECRET };
  if (isDeepStrictEqual({ ...current }, wanted)) return;
  await retryWhileBusy(() =>
    lambda.send(
      new UpdateFunctionConfigurationCommand({
        ...name,
        Environment: { Variables: wanted },
      }),
    ),
  );
}

/** Brings a spare to main's migrations, holding it so no PR takes it halfway. */
async function updateSpare(bucket: string, { name, databaseHost }: Slot) {
  if (!(await hasNewMigrations(databaseHost))) return;
  if (!(await claim(bucket, name, "pool"))) return;
  await runMigrations(databaseHost, "preview");
  await releaseClaim(bucket, name);
}

/**
 * Deletes the environments of closed PRs and keeps spares ready. It compares what there is with
 * what there should be, so a run that failed or never started is made up for by the next one.
 * Only one may run at a time.
 */
export async function tidyPool() {
  const setup = await readSetup();
  const bucket = setup.previewBucket;
  // Claims before PRs: a PR opened in between would look closed the other way round
  const [slots, claims] = [await readSlots(bucket), await readClaims(bucket)];
  const open = await readOpenPullRequests();

  // A spare that the pool still holds comes from a run that stopped halfway, so it goes too
  const keep = slots.filter(({ name }) => {
    const owner = claims.get(name);
    return owner === undefined || open.has(owner);
  });
  await removeOthers(bucket, new Set(keep.map(({ name }) => name)));

  const settings = await readSettings("preview");
  for (const { name } of keep) await updateSettings(name, settings);

  const free = keep.filter(({ name }) => !claims.has(name));
  await step("Bring the spares up to date", async () => {
    for (const slot of free) await updateSpare(bucket, slot);
  });

  // Read again, because a PR may have taken one meanwhile
  const now = await readClaims(bucket);
  const missing = spares - free.filter(({ name }) => !now.has(name)).length;
  for (let i = 0; i < missing; i++) await createSlot(setup);
}
