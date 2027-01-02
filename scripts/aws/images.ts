import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DescribeImagesCommand,
  ECRClient,
  GetAuthorizationTokenCommand,
  type ImageDetail,
  paginateDescribeImages,
  RepositoryNotFoundException,
} from "@aws-sdk/client-ecr";
import { newReleaseId } from "./release";
import { region, setOutput, step } from "./shared";
import { confirm, planStack } from "./stack";
import { registryHost, registryName, tagsFor } from "./stage-names";

export const ecr = new ECRClient({ region });

/** The kind of processor of the function in infra/stage.yaml. */
export const platform = "linux/arm64";

export const imageUri = (account: string, digest: string) =>
  `${registryHost(account)}/${registryName()}@${digest}`;

/**
 * Runs Docker. Its own output goes to the terminal, unless it contains the account number (`quiet`)
 * or the caller wants it (`read`).
 */
export function docker(
  args: string[],
  {
    input,
    env,
    quiet,
    read,
  }: {
    input?: string;
    env?: Record<string, string>;
    quiet?: boolean;
    read?: boolean;
  } = {},
) {
  const { status, error, stdout } = spawnSync("docker", args, {
    encoding: "utf8",
    input,
    env: { ...process.env, ...env },
    stdio: [
      input === undefined ? "ignore" : "pipe",
      read ? "pipe" : quiet ? "ignore" : "inherit",
      "inherit",
    ],
  });
  if (error) throw new Error(`Docker doesn't run: ${error.message}`);
  if (status !== 0) throw new Error(`docker ${args[0]} failed`);
  return stdout ?? "";
}

/** Lets Docker use the registry, for twelve hours. */
export async function signInDocker(account: string) {
  const { authorizationData } = await ecr.send(
    new GetAuthorizationTokenCommand({}),
  );
  const token = authorizationData?.[0]?.authorizationToken ?? "";
  const [user = "", password = ""] = Buffer.from(token, "base64")
    .toString()
    .split(":");
  docker(
    ["login", "--username", user, "--password-stdin", registryHost(account)],
    { input: password, quiet: true },
  );
}

/** Lambda takes an image for one processor, not a list of images for several. */
const isSingle = ({ imageManifestMediaType = "" }: ImageDetail) =>
  !/index|manifest\.list/.test(imageManifestMediaType);

/**
 * Stops before anything changes when Lambda couldn't run the image. Takes its digest or its tag, and
 * returns the digest that the registry knows it by.
 */
export async function checkImage(wanted: string) {
  const isDigest = wanted.startsWith("sha256:");
  const { imageDetails } = await ecr
    .send(
      new DescribeImagesCommand({
        repositoryName: registryName(),
        imageIds: [isDigest ? { imageDigest: wanted } : { imageTag: wanted }],
      }),
    )
    .catch((error) => {
      if (error instanceof Error && error.name === "ImageNotFoundException") {
        throw new Error(`The registry has no image ${wanted}`);
      }
      throw error;
    });
  const [image] = imageDetails ?? [];
  if (!image?.imageDigest || !isSingle(image)) {
    throw new Error(`${wanted} is a list of images. Lambda needs a single one`);
  }
  return image.imageDigest;
}

/** The image pushed last, for a function that has to have one when it is created. */
export async function newestImage() {
  const images: ImageDetail[] = [];
  try {
    for await (const page of paginateDescribeImages(
      { client: ecr },
      { repositoryName: registryName(), filter: { tagStatus: "TAGGED" } },
    )) {
      images.push(...(page.imageDetails ?? []).filter(isSingle));
    }
  } catch (error) {
    if (!(error instanceof RepositoryNotFoundException)) throw error;
  }
  const time = ({ imagePushedAt }: ImageDetail) => Number(imagePushedAt ?? 0);
  const newest = images.sort((a, b) => time(b) - time(a))[0]?.imageDigest;
  if (!newest) {
    throw new Error("The registry has no image yet. Run `pnpm aws push` first");
  }
  return newest;
}

/** Creates or changes the registry, and returns whether it is there as it should be. */
export async function createRegistry(yes: boolean) {
  const plan = await planStack({
    template: "infra/registry.yaml",
    tags: tagsFor(),
  });
  if (!plan) return true;
  console.log(`The registry ${registryName()} would change:`);
  for (const line of plan.lines) console.log(line);
  if (!yes && !(await confirm("Make these changes?"))) {
    await plan.discard();
    return false;
  }
  await step("Change the registry", plan.apply);
  return true;
}

/** Builds the image from this folder and puts it in the registry. */
export async function push(account: string, yes: boolean) {
  if (!(await createRegistry(yes))) {
    console.log("Nothing changed.");
    return;
  }
  await signInDocker(account);
  const git = spawnSync("git", ["status", "--porcelain"], { encoding: "utf8" });
  const changed = git.stdout.trim() ? "-changed" : "";
  const tag = newReleaseId() + changed;
  if (changed) console.log("The image contains changes you didn't commit.");

  const folder = mkdtempSync(join(tmpdir(), "image-"));
  const metadata = join(folder, "metadata.json");
  try {
    await step("Build and push the image", async () =>
      docker(
        [
          "buildx",
          "build",
          `--platform=${platform}`,
          // These would make it a list of images, which Lambda refuses
          "--provenance=false",
          "--sbom=false",
          `--tag=${registryHost(account)}/${registryName()}:${tag}`,
          `--metadata-file=${metadata}`,
          "--progress=quiet",
          "--push",
          ".",
        ],
        { quiet: true },
      ),
    );
    const { "containerimage.digest": digest } = JSON.parse(
      readFileSync(metadata, "utf8"),
    ) as Record<string, string>;
    if (!digest) throw new Error("Docker didn't say the digest of the image");
    await checkImage(digest);
    console.log(`Pushed ${tag}. Its digest:\n${digest}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The one image that `docker load` says it found in a file. */
export function loadedImage(output: string) {
  const names = [...output.matchAll(/^Loaded image(?: ID)?: (\S+)$/gm)];
  const [name] = names.map((match) => match[1]);
  if (!name || names.length > 1) {
    throw new Error(`The file must have one image. It has ${names.length}`);
  }
  return name;
}

/**
 * Puts in the registry an image that `docker save` wrote to a file. For GitHub, where the job that
 * builds has no AWS rights. It doesn't create the registry, because the role for GitHub can't.
 */
export const pushFile = (account: string, file: string) =>
  pushImage(account, loadImage(file));

/** Gives Docker the image in a file, and returns its name. */
export const loadImage = (file: string) =>
  loadedImage(docker(["load", "--input", file], { read: true }));

/** Puts in the registry an image that Docker has on this machine, and returns its digest there. */
export async function pushImage(account: string, image: string) {
  await signInDocker(account);
  const tag = newReleaseId();
  const target = `${registryHost(account)}/${registryName()}:${tag}`;
  docker(["tag", image, target]);
  await step("Push the image", async () =>
    docker(["push", "--quiet", target], { quiet: true }),
  );
  // As the registry says it: pushing can compress the image again and change its digest
  const digest = await checkImage(tag);
  console.log(`Pushed ${tag}. Its digest:\n${digest}`);
  setOutput("digest", digest);
  return digest;
}
