import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import {
  GetAliasCommand,
  paginateListVersionsByFunction,
  PublishVersionCommand,
  UpdateAliasCommand,
  UpdateFunctionCodeCommand,
  waitUntilFunctionUpdated,
} from "@aws-sdk/client-lambda";
import { paginateListObjectsV2, PutObjectCommand } from "@aws-sdk/client-s3";
import { lambda, readText, retryWhileBusy, s3, sleep, step } from "./shared";

/** One environment to deploy to: a preview or production. */
export type Target = {
  /** Shown in logs and traces, such as "pr-42" */
  name: string;
  functionName: string;
  bucket: string;
  /** Folder in the bucket, empty for production */
  folder: string;
  site: string;
  databaseHost: string;
};

export type Release = { id: string; version: string };

const pages = "dist/client";
const live = "live";

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};

/** Builds the pages and the API. The result fits every environment. */
export const build = () =>
  new Promise<void>((resolve, reject) => {
    const child = spawn("pnpm", ["run", "build:aws"], { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error("The build failed")),
    );
  });

/** The commit, to find a version by, and the time, because a commit can be deployed twice. */
export function newReleaseId() {
  const commit =
    process.env.RELEASE_COMMIT ||
    spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout;
  return `${commit.slice(0, 7)}-${Date.now().toString(36)}`;
}

export const releaseTag = (release: string) =>
  `<meta name="release" content="${release}">`;

export function putFile(
  { bucket, folder }: Pick<Target, "bucket" | "folder">,
  file: string,
  body: string | Uint8Array,
) {
  return s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: folder + file,
      Body: body,
      ContentType: types[extname(file)] ?? "application/octet-stream",
      // Assets have a hash in the name. Older ones stay, so open tabs and rollbacks keep working
      CacheControl: file.startsWith("assets/")
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    }),
  );
}

const keptPage = (release: string) => `releases/${release}/index.html`;
// Releases from before responses were streamed have the mark "worked". They can't run any more
const workedMark = (release: string) => `releases/${release}/worked-streaming`;

/** Notes that a release passed its check, so a rollback may choose it. */
export const markAsWorking = (target: Target, { id }: Release) =>
  putFile(target, workedMark(id), "yes");

/** Everything but the start page, which decides what visitors get and so goes last. */
async function uploadPages(target: Target, release: string) {
  const files = readdirSync(pages, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(pages.length + 1))
    .filter((file) => file !== "index.html");
  const index = readFileSync(join(pages, "index.html"), "utf8").replace(
    "</head>",
    () => `${releaseTag(release)}</head>`,
  );
  await Promise.all([
    ...files.map((file) =>
      putFile(target, file, readFileSync(join(pages, file))),
    ),
    putFile(target, keptPage(release), index),
  ]);
}

/** The code and what this environment is called and uses, as one zip. */
function zipApi(target: Target, release: string) {
  const settings = {
    NODE_ENV: "production",
    RELEASE: release,
    APP_ENV: target.name,
    BETTER_AUTH_URL: target.site,
    DSQL_ENDPOINT: target.databaseHost,
    DB_RETRY: "1",
    // Not used next to DSQL_ENDPOINT, but the app wants a value
    DATABASE_URL: "postgres://unused",
  };
  writeFileSync("dist/lambda/settings.json", JSON.stringify(settings));
  rmSync("dist/lambda.zip", { force: true });
  const { status, stderr } = spawnSync(
    "zip",
    ["-qrj", "dist/lambda.zip", "dist/lambda"],
    { encoding: "utf8" },
  );
  if (status !== 0) throw new Error(`zip failed: ${stderr}`);
  return readFileSync("dist/lambda.zip");
}

const waiting = { client: lambda, minDelay: 1, maxDelay: 1, maxWaitTime: 120 };

/** Uploads the API as a new version, which no visitor gets yet. */
async function publishApi(target: Target, release: string) {
  const name = { FunctionName: target.functionName };
  // A deploy that was stopped may have left an update running
  await waitUntilFunctionUpdated(waiting, name);
  const ZipFile = zipApi(target, release);
  await retryWhileBusy(() =>
    lambda.send(new UpdateFunctionCodeCommand({ ...name, ZipFile })),
  );
  await waitUntilFunctionUpdated(waiting, name);
  const { Version } = await retryWhileBusy(() =>
    lambda.send(new PublishVersionCommand({ ...name, Description: release })),
  );
  if (!Version) throw new Error("Lambda returned no version");
  return Version;
}

export async function upload(target: Target): Promise<Release> {
  const id = newReleaseId();
  const [version] = await Promise.all([
    publishApi(target, id),
    uploadPages(target, id),
  ]);
  return { id, version };
}

/**
 * Makes a release live. The API goes first: the new page may need it, and an old page must work
 * with it anyway.
 */
async function point(target: Target, { id, version }: Release) {
  const page = await readText(target.bucket, target.folder + keptPage(id));
  if (!page) throw new Error(`The start page of ${id} is missing`);
  await lambda.send(
    new UpdateAliasCommand({
      FunctionName: target.functionName,
      Name: live,
      FunctionVersion: version,
    }),
  );
  await putFile(target, "index.html", page);
}

/** Waits until visitors get both the page and the API of the release. */
async function check({ site }: Target, release: string) {
  // A new connection each time, because one that stays open sees a single CloudFront server
  const init = { keepalive: false, signal: AbortSignal.timeout(30_000) };
  let last = "no answer";
  while (!init.signal.aborted) {
    try {
      const [api, page] = await Promise.all([
        fetch(`${site}/api/health`, init),
        fetch(site, init),
      ]);
      const [health, html] = await Promise.all([api.text(), page.text()]);
      last = `API ${api.status}, page ${page.status}`;
      const isNew =
        api.headers.get("x-release") === release &&
        html.includes(releaseTag(release));
      // The text too: with the wrong kind of address the status is 200, but the text is broken
      if (api.ok && page.ok && isNew && health === '{"status":"ok"}') return;
    } catch (error) {
      if (!init.signal.aborted) last = String(error);
    }
    await sleep(200);
  }
  throw new Error(`${release} doesn't answer as it should: ${last}`);
}

/** Makes a release live, and puts the previous one back if it doesn't work. */
export async function switchTo(
  target: Target,
  release: Release,
  previous?: Release,
) {
  try {
    await step(`Switch to ${release.id}`, () => point(target, release));
    await step("Check it", () => check(target, release.id));
  } catch (error) {
    if (previous) {
      await step(`Put ${previous.id} back`, () => point(target, previous));
    }
    throw error;
  }
}

/** Every release that worked, newest first, and the one that is live. */
export async function readReleases({ functionName, bucket, folder }: Target) {
  const files = new Set<string>();
  for await (const page of paginateListObjectsV2(
    { client: s3 },
    { Bucket: bucket, Prefix: `${folder}releases/` },
  )) {
    for (const { Key } of page.Contents ?? []) if (Key) files.add(Key);
  }

  const releases: Release[] = [];
  for await (const page of paginateListVersionsByFunction(
    { client: lambda },
    { FunctionName: functionName },
  )) {
    for (const { Version, Description } of page.Versions ?? []) {
      // The setup's first version is empty and has no description
      if (Version && Version !== "$LATEST" && Description) {
        releases.push({ id: Description, version: Version });
      }
    }
  }
  releases.sort((a, b) => Number(b.version) - Number(a.version));

  const alias = await lambda.send(
    new GetAliasCommand({ FunctionName: functionName, Name: live }),
  );
  return {
    releases: releases.filter(({ id }) => files.has(folder + workedMark(id))),
    current: releases.find((r) => r.version === alias.FunctionVersion),
  };
}
