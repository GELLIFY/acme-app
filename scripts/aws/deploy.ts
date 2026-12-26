import { existsSync } from "node:fs";
import { chooseRelease } from "./choose-release";
import { runMigrations } from "./database";
import { claim, readClaims, readSlots, type Slot } from "./registry";
import {
  build,
  markAsWorking,
  readReleases,
  switchTo,
  type Target,
  upload,
} from "./release";
import {
  previewFunction,
  productionFunction,
  readSetup,
  setOutput,
  sleep,
  step,
} from "./shared";

/** The PR's own environment, or a spare that becomes it. */
async function takeSlot(bucket: string, pr: string): Promise<Slot> {
  const giveUp = Date.now() + 15 * 60_000;
  let told = false;
  while (Date.now() < giveUp) {
    const [slots, claims] = await Promise.all([
      readSlots(bucket),
      readClaims(bucket),
    ]);
    const own = slots.find(({ name }) => claims.get(name) === pr);
    if (own) return own;
    for (const slot of slots.filter(({ name }) => !claims.has(name))) {
      if (await claim(bucket, slot.name, pr)) return slot;
    }
    if (!told) console.log("No spare environment is ready. Waiting for one.");
    told = true;
    await sleep(5000);
  }
  throw new Error(
    "No spare environment after 15 minutes. Look at the Preview pool workflow.",
  );
}

export async function deployPreview(pr: string) {
  if (!/^[1-9]\d*$/.test(pr)) throw new Error("Give the number of the PR");
  // Side by side, because the build doesn't need to know the environment
  const [target] = await Promise.all([
    step("Find the environment", async (): Promise<Target> => {
      const { previewBucket } = await readSetup();
      const slot = await takeSlot(previewBucket, pr);
      return {
        name: `pr-${pr}`,
        functionName: previewFunction(slot.name),
        bucket: previewBucket,
        folder: `${slot.name}/`,
        site: slot.site,
        databaseHost: slot.databaseHost,
      };
    }),
    step("Build", build),
  ]);
  await step("Run new migrations", () =>
    runMigrations(target.databaseHost, "preview"),
  );
  const release = await step("Upload", () => upload(target));
  await switchTo(target, release);
  setOutput("url", target.site);
  console.log(`Live at ${target.site}`);
}

async function productionTarget(): Promise<Target> {
  const setup = await readSetup();
  return {
    name: "production",
    functionName: productionFunction,
    bucket: setup.productionBucket,
    folder: "",
    site: setup.productionSite,
    databaseHost: setup.productionDatabase,
  };
}

/** Deploys what `pnpm build:aws` made, which another job may have done. */
export async function deployProduction() {
  if (!existsSync("dist/lambda/index.mjs")) {
    throw new Error("Run `pnpm build:aws` first");
  }
  const target = await productionTarget();
  const { current } = await readReleases(target);
  await step("Run new migrations", () =>
    runMigrations(target.databaseHost, "production"),
  );
  const release = await step("Upload", () => upload(target));
  await switchTo(target, release, current);
  await markAsWorking(target, release);
  setOutput("url", target.site);
  console.log(`Live at ${target.site}`);
}

/** Puts an earlier release back. The database stays as it is. */
export async function rollBack(wanted: string) {
  const target = await productionTarget();
  const { releases, current } = await readReleases(target);
  const release = chooseRelease(releases, current, wanted);
  await switchTo(target, release, current);
  setOutput("url", target.site);
  console.log(`${release.id} is live again. Now revert the change on main.`);
}

export async function listReleases() {
  const { releases, current } = await readReleases(await productionTarget());
  for (const { id, version } of releases.slice(0, 20)) {
    const [commit = "", time = ""] = id.split("-");
    const when = new Date(Number.parseInt(time, 36)).toISOString();
    const mark = version === current?.version ? "  <- live" : "";
    console.log(`${commit}  ${when.slice(0, 16)}  ${id}${mark}`);
  }
}
