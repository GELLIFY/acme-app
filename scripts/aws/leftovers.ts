import {
  CloudFrontClient,
  DescribeFunctionCommand,
  ListCachePoliciesCommand,
} from "@aws-sdk/client-cloudfront";
import {
  CloudWatchLogsClient,
  DescribeLogGroupsCommand,
} from "@aws-sdk/client-cloudwatch-logs";
import { DescribeRepositoriesCommand } from "@aws-sdk/client-ecr";
import {
  GetRoleCommand,
  IAMClient,
  paginateListRoles,
  type Role,
} from "@aws-sdk/client-iam";
import { GetFunctionConfigurationCommand } from "@aws-sdk/client-lambda";
import {
  DescribeDBClusterAutomatedBackupsCommand,
  DescribeDBClustersCommand,
  DescribeDBClusterSnapshotsCommand,
  RDSClient,
} from "@aws-sdk/client-rds";
import {
  paginateGetResources,
  ResourceGroupsTaggingAPIClient,
} from "@aws-sdk/client-resource-groups-tagging-api";
import { ecr } from "./images";
import { lambda, project, region, sleep } from "./shared";
import { describeStack } from "./stack";
import { stackName } from "./stage-names";
import { readStageSettings } from "./stage-settings";
import { list } from "./trial";

const rds = new RDSClient({ region });
const iam = new IAMClient({ region });
const logs = new CloudWatchLogsClient({ region });
// Its parts are in no region, and AWS lists their tags in this one
const everywhere = "us-east-1";
const cloudFront = new CloudFrontClient({ region: everywhere });

/** The tag on everything that a trial makes, with the name of its stage. */
export const trialTag = "trial";

/** How AWS says that there is no such thing. */
const notThere = [
  "DBClusterAutomatedBackupNotFoundFault",
  "DBClusterNotFoundFault",
  "NoSuchEntityException",
  "NoSuchFunctionExists",
  "RepositoryNotFoundException",
  "ResourceNotFoundException",
];

/** The answer, or undefined when AWS says that there is no such thing. Any other error stays one. */
export async function ifThere<T>(answer: Promise<T>) {
  try {
    return await answer;
  } catch (error) {
    if (error instanceof Error && notThere.includes(error.name)) return;
    throw error;
  }
}

/** AWS makes up the name, and may cut the stack's in it. So it takes the text in infra/stage.yaml. */
export const isRoleOf = (stack: string, { Description }: Partial<Role>) =>
  Description === `The app in ${stack}`;

/** The roles of a trial. With the role of infra/nightly.yaml they have a fixed name. */
async function findRoles(name: string, isLimited: boolean) {
  if (isLimited) {
    // It may not list the roles of the account
    const RoleName = `${name}-app`;
    const answer = await ifThere(iam.send(new GetRoleCommand({ RoleName })));
    return answer ? [RoleName] : [];
  }
  const roles: Role[] = [];
  for await (const page of paginateListRoles({ client: iam }, {})) {
    roles.push(...(page.Roles ?? []));
  }
  return roles.filter((role) => isRoleOf(name, role));
}

async function findCachePolicies(name: string) {
  const names: (string | undefined)[] = [];
  let Marker: string | undefined;
  do {
    const { CachePolicyList } = await cloudFront.send(
      new ListCachePoliciesCommand({ Type: "custom", Marker }),
    );
    for (const { CachePolicy } of CachePolicyList?.Items ?? []) {
      names.push(CachePolicy?.CachePolicyConfig?.Name);
    }
    Marker = CachePolicyList?.NextMarker;
  } while (Marker);
  return names.filter((policy) => policy === `${name}-assets`);
}

/** Asks AWS for each part of a trial by its name. */
async function findByName(stage: string, registry: string, isLimited: boolean) {
  const name = stackName(stage);
  const DBClusterIdentifier = name;
  const asked: Record<string, Promise<unknown[] | undefined>> = {
    "stack of the stage": describeStack(name).then((s) => s && [s.StackStatus]),
    "stack of the registry": describeStack(registry).then(
      (s) => s && [s.StackStatus],
    ),
    registry: ifThere(
      ecr.send(
        new DescribeRepositoriesCommand({ repositoryNames: [registry] }),
      ),
    ).then((answer) => answer?.repositories),
    function: ifThere(
      lambda.send(new GetFunctionConfigurationCommand({ FunctionName: name })),
    ).then((answer) => answer && [answer]),
    database: ifThere(
      rds.send(new DescribeDBClustersCommand({ DBClusterIdentifier })),
    ).then((answer) => answer?.DBClusters),
    "snapshot of the database": ifThere(
      rds.send(new DescribeDBClusterSnapshotsCommand({ DBClusterIdentifier })),
    ).then((answer) => answer?.DBClusterSnapshots),
    "backup of the database": ifThere(
      rds.send(
        new DescribeDBClusterAutomatedBackupsCommand({ DBClusterIdentifier }),
      ),
    ).then((answer) => answer?.DBClusterAutomatedBackups),
    "log group": logs
      .send(new DescribeLogGroupsCommand({ logGroupNamePrefix: `/${name}` }))
      .then(({ logGroups }) =>
        logGroups?.filter((group) => group.logGroupName === `/${name}`),
      ),
    "role of the function": findRoles(name, isLimited),
    "setting or secret": readStageSettings(stage).then(Object.keys),
    "CloudFront function": ifThere(
      cloudFront.send(new DescribeFunctionCommand({ Name: `${name}-edge` })),
    ).then((answer) => answer && [answer]),
    "CloudFront cache policy": findCachePolicies(name),
  };
  const answers = await Promise.all(
    Object.entries(asked).map(async ([what, answer]) => {
      const count = (await answer)?.length ?? 0;
      return count > 0 ? [`${what}${count > 1 ? ` (${count})` : ""}`] : [];
    }),
  );
  return answers.flat();
}

/** Without the account number, because the logs of a public repository are public. */
export const withoutAccount = (text: string) =>
  text.replace(/(?<!\w)\d{12}(?!\w)/g, "<account>");

/** What AWS lists with the tag of a trial, also what has no name, such as a distribution. */
async function findByTag(stage: string) {
  const regions = [region, everywhere].map(async (where) => {
    const client = new ResourceGroupsTaggingAPIClient({ region: where });
    const arns: string[] = [];
    for await (const page of paginateGetResources(
      { client },
      {
        TagFilters: [
          { Key: "project", Values: [project] },
          { Key: trialTag, Values: [stage] },
        ],
      },
    )) {
      for (const { ResourceARN } of page.ResourceTagMappingList ?? []) {
        if (ResourceARN) arns.push(withoutAccount(ResourceARN));
      }
    }
    return arns;
  });
  return (await Promise.all(regions)).flat();
}

/** Where a trial can leave something. `isLimited`: signed in with the role of infra/nightly.yaml. */
export type Place = { stage: string; registry: string; isLimited: boolean };

export const findLeftovers = async ({ stage, registry, isLimited }: Place) => ({
  byName: await findByName(stage, registry, isLimited),
  byTag: await findByTag(stage),
});

/**
 * Stops if something is left. It waits a little first: AWS still lists some things by their tag just
 * after it has deleted them.
 */
export async function checkNothingLeft(
  find: () => ReturnType<typeof findLeftovers>,
  { seconds = 300, pause = 10_000 } = {},
) {
  const giveUp = Date.now() + seconds * 1000;
  for (;;) {
    const { byName, byTag } = await find();
    if (byName.length + byTag.length === 0) return;
    if (Date.now() > giveUp) {
      throw new Error(`This is left on AWS:\n${list([...byName, ...byTag])}`);
    }
    await sleep(pause);
  }
}
