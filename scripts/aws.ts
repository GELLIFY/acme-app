/**
 * Everything the project does on AWS. The workflows in .github/workflows run most of it.
 *
 *   pnpm aws setup              create or change the shared parts and production (a person)
 *   pnpm aws settings           give production its values from Parameter Store (a person)
 *   pnpm aws github             connect the GitHub repository (a person)
 *   pnpm aws releases           list what production can go back to
 *   pnpm aws rollback [release] put an earlier release back, by default the previous one
 *   pnpm aws production         deploy what `pnpm build:aws` made
 *   pnpm aws preview <pr>       deploy to the environment of a pull request
 *   pnpm aws pool               delete what closed PRs used, and keep a spare ready
 *
 * Stages from the container image, see docs/agents/aws.md:
 *
 *   pnpm aws push                    build the image, put it in the registry, print its digest
 *   pnpm aws push <file>             the same with an image that `docker save` wrote
 *   pnpm aws up <stage>              create or change a stage, after showing what would change
 *   pnpm aws up <stage> --github     the same, with a role that lets GitHub release to it
 *   pnpm aws up <stage> --cloudfront the same, with CloudFront in front of it
 *   pnpm aws github <stage>          let only main use the stage's environment on GitHub
 *   pnpm aws release <stage> <digest> run its migrations, then the image itself
 *   pnpm aws running <stage>         print the digest of the image it runs
 *   pnpm aws promote <from> <to>     run on a stage the image that another one runs
 *   pnpm aws back <stage>            put the image from before back
 *   pnpm aws stages                  list the stages and what they run
 *   pnpm aws down <stage>            delete a stage with its data
 *   pnpm aws remove-registry         delete the registry with its images, if no stage uses it
 *   pnpm aws trial night-<name>      try all of this on a stage of its own, then remove everything
 *   pnpm aws trial night-<name> <file>  the same with an image that `docker save` wrote
 *   pnpm aws nightly                 let GitHub run that trial every night
 *   pnpm aws nightly --off           take that away again
 */
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import {
  deployPreview,
  deployProduction,
  listReleases,
  rollBack,
} from "./aws/deploy";
import { tidyPool } from "./aws/pool";
import { applySettings, connectGitHub, setUp } from "./aws/setup";
import { region } from "./aws/shared";

const [command = "", argument = "", ...more] = process.argv.slice(2);
// For the stages. The other commands look for --yes themselves
const flags = process.argv.slice(2).filter((word) => word.startsWith("--"));
const second = more.find((word) => !word.startsWith("--")) ?? "";
const yes = flags.includes("--yes");

const commands: Record<string, (account: string) => Promise<unknown>> = {
  setup: setUp,
  settings: applySettings,
  // Also with an empty name, such as a variable without a value: that must not reach production
  github: async (account) =>
    process.argv.length > 3
      ? (await import("./aws/stage-github")).connectStage(account, argument)
      : connectGitHub(account),
  releases: listReleases,
  rollback: () => rollBack(argument),
  production: deployProduction,
  preview: () => deployPreview(argument),
  pool: tidyPool,
  // Loaded only when asked for, so they can't break the commands above
  push: async (account) => {
    const images = await import("./aws/images");
    return argument && !argument.startsWith("--")
      ? images.pushFile(account, argument)
      : images.push(account, yes);
  },
  up: async (account) =>
    (await import("./aws/stages")).up(account, argument, {
      yes,
      github: flags.includes("--github"),
      cloudFront: flags.includes("--cloudfront"),
    }),
  release: async (account) =>
    (await import("./aws/stage-release")).release(account, argument, second),
  running: async () =>
    (await import("./aws/stage-release")).showRunning(argument),
  promote: async (account) =>
    (await import("./aws/stage-release")).promote(account, argument, second),
  back: async (account) =>
    (await import("./aws/stage-release")).back(account, argument),
  stages: async () => (await import("./aws/stages")).listStages(),
  down: async () => (await import("./aws/stages")).down(argument, flags),
  "remove-registry": async () =>
    (await import("./aws/remove-registry")).removeRegistry(yes),
  trial: async (account) =>
    (await import("./aws/trial-aws")).trial(account, argument, second),
  nightly: async (account) => {
    const { turnOn, turnOff } = await import("./aws/nightly");
    return flags.includes("--off") ? turnOff(yes) : turnOn(account, yes);
  },
};

const run = commands[command];
if (!run) {
  console.error(`Use one of: ${Object.keys(commands).join(", ")}`);
  process.exit(1);
}

const { Account = "" } = await new STSClient({ region }).send(
  new GetCallerIdentityCommand({}),
);
// The logs of a public repository are public
if (!process.env.CI) {
  console.log(`AWS account ${Account}`);
  // A wrong profile must not change anything
  if (process.env.AWS_ACCOUNT_ID !== Account) {
    console.error("Set AWS_ACCOUNT_ID to this number if it is the right one.");
    process.exit(1);
  }
}
await run(Account);
