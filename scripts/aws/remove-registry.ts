import {
  paginateDescribeStacks,
  type Stack,
  type Tag,
} from "@aws-sdk/client-cloudformation";
import {
  DeleteRepositoryCommand,
  paginateDescribeImages,
  RepositoryNotFoundException,
} from "@aws-sdk/client-ecr";
import { GetAliasCommand, GetFunctionCommand } from "@aws-sdk/client-lambda";
import { readHistory } from "./history";
import { ecr } from "./images";
import { ifThere } from "./leftovers";
import { gh, repository } from "./setup";
import { cfn, lambda, step } from "./shared";
import { confirm, deleteStack, findStack } from "./stack";
import { isOurs, registryName, stackName } from "./stage-names";

/** The tag that says which repository a registry is for, as <owner>/<repo>. Many don't have it. */
export const ownerTag = "repository";

/** The repository this runs for. In a workflow GitHub says it, and `gh` may have no sign-in there. */
export const ownRepository = (env = process.env, run = gh) =>
  env.GITHUB_REPOSITORY || repository(run);

/** Stops at something that says it is another repository's. Returns whether it says that it is ours. */
export function checkOwner(
  what: string,
  tags: Tag[] | undefined,
  repo: string,
) {
  const owner = tags?.find(({ Key }) => Key === ownerTag)?.Value;
  if (owner && owner.toLowerCase() !== repo.toLowerCase()) {
    throw new Error(
      `${what} belongs to another repository, ${owner}. This one is ${repo}. Nothing changed`,
    );
  }
  return owner !== undefined;
}

/** How many images are in a registry, or undefined when AWS has no such registry. */
export async function countImages(repositoryName: string) {
  let count = 0;
  try {
    const pages = paginateDescribeImages({ client: ecr }, { repositoryName });
    for await (const { imageDetails } of pages) {
      count += imageDetails?.length ?? 0;
    }
  } catch (error) {
    if (error instanceof RepositoryNotFoundException) return undefined;
    throw error;
  }
  return count;
}

const isFrom = (registry: string, image?: string) =>
  image?.includes(`/${registry}@`) || image?.includes(`/${registry}:`) || false;

/**
 * Every image that the function of a stage runs or can go back to. A stage that is half created can lack
 * the function or a version.
 */
async function imagesOf(FunctionName: string) {
  const live = await ifThere(
    lambda.send(new GetAliasCommand({ FunctionName, Name: "live" })),
  );
  // Without a version it is what the last release left, also one that failed
  const versions = [
    undefined,
    live?.FunctionVersion,
    ...(readHistory(live?.Description) ?? []),
  ];
  const found = await Promise.all(
    versions.map((Qualifier) =>
      ifThere(lambda.send(new GetFunctionCommand({ FunctionName, Qualifier }))),
    ),
  );
  return found.map((version) => version?.Code?.ImageUri);
}

/**
 * The stacks whose image comes from a registry. Any stack of the account with the parameter of a stage
 * counts, because a stage can belong to another project.
 */
export async function whoUses(
  registry: string,
  stacks: AsyncIterable<Stack>,
  images = imagesOf,
) {
  const users: string[] = [];
  for await (const stack of stacks) {
    const { StackName = "", Parameters, Tags } = stack;
    const first = Parameters?.find((p) => p.ParameterKey === "Image");
    const stage = Tags?.find((tag) => tag.Key === "stage")?.Value;
    const used =
      isFrom(registry, first?.ParameterValue) ||
      (stage !== undefined &&
        isOurs(Tags, stage) &&
        (await images(stackName(stage))).some((uri) => isFrom(registry, uri)));
    if (used) users.push(StackName);
  }
  return users;
}

/** Every stack of the account in this region. */
export async function* allStacks() {
  for await (const { Stacks } of paginateDescribeStacks({ client: cfn }, {})) {
    yield* Stacks ?? [];
  }
}

/** Deletes the registry with its images, without a question and without looking at who uses it. */
export async function deleteRegistry() {
  const repositoryName = registryName();
  // Checks that these commands made it
  await findStack();
  // First, because AWS deletes a stack with a registry only when that is empty
  await ecr
    .send(new DeleteRepositoryCommand({ repositoryName, force: true }))
    .catch((error) => {
      // An earlier run may have stopped after this
      if (!(error instanceof RepositoryNotFoundException)) throw error;
    });
  await deleteStack();
}

/** Deletes the registry with its images, once no stage uses it. */
export async function removeRegistry(
  yes: boolean,
  {
    repo = ownRepository,
    find = findStack,
    count = countImages,
    users = (name: string) => whoUses(name, allStacks()),
    ask = confirm,
    remove = deleteRegistry,
  } = {},
) {
  const name = registryName();
  const stack = await find();
  if (!stack) throw new Error(`There is no registry ${name} of this project`);
  const isKnown = checkOwner(`The registry ${name}`, stack.Tags, repo());
  const using = await users(name);
  if (using.length > 0) {
    throw new Error(
      `The registry ${name} is in use by ${using.join(", ")}. Delete those stages first, with "pnpm aws down <stage>". Nothing changed`,
    );
  }

  const images = (await count(name)) ?? 0;
  console.log(`This deletes the registry ${name} forever, with ${images} image${images === 1 ? "" : "s"}.
No stage uses it.`);
  if (!isKnown) {
    console.log(
      "It doesn't say which repository it belongs to. Two projects can have the same name, so be sure that it is yours.",
    );
  }
  // --yes can't know whose it is
  if (!(yes && isKnown) && !(await ask("Delete all of it?", name))) {
    console.log("Nothing changed.");
    return;
  }
  await step("Delete the registry", remove);
  console.log(`The registry ${name} is gone.`);
}
