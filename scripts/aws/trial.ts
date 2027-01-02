import { stackName } from "./stage-names";

// The trial of the stages: what it does and in which order. The steps themselves are in
// trial-aws.ts, so that the tests can run this without AWS.

/** How the stage of a trial starts. The role in infra/nightly.yaml knows a trial by it. */
export const trialPrefix = "night-";

/** How the name of everything that a trial makes starts, on AWS. */
export const trialNames = stackName(`${trialPrefix}x`).slice(0, -1);

/** Stops at a name that isn't a trial's, so a trial can never touch `staging` or `production`. */
export function checkTrial(stage: string) {
  if (!stage.startsWith(trialPrefix)) {
    throw new Error(
      `"${stage}" can't be a trial: its name has to start with ${trialPrefix}, such as ${trialPrefix}1. A trial deletes the stage it uses`,
    );
  }
  stackName(stage); // stops if it can't be a stage
  return stage;
}

/** What a trial does. Each one is a step, and its failure is the failure of the trial. */
export type Steps = {
  /** What an earlier trial left. Stops if it isn't a trial's of this repository. */
  findEarlier: () => Promise<string[]>;
  build: () => Promise<unknown>;
  createRegistry: () => Promise<unknown>;
  /** Puts an image in the registry and returns its digest. */
  push: (image: "first" | "second") => Promise<string>;
  createStage: () => Promise<unknown>;
  release: (digest: string) => Promise<unknown>;
  /** Everything a visitor expects of the stage while it runs this image. */
  check: (digest: string) => Promise<unknown>;
  back: () => Promise<unknown>;
  /** Both find nothing to do when there is nothing. */
  removeStage: () => Promise<unknown>;
  removeRegistry: () => Promise<unknown>;
  /** Stops if something is left. */
  checkNothingLeft: () => Promise<unknown>;
};

export type Time = { name: string; seconds: number; failed: boolean };

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Runs the whole trial. Whatever fails, it removes everything and only then reports the failure. What
 * it returns has the time of each step that ran, in order.
 */
export async function runTrial(
  steps: Steps,
  log: (line: string) => void = console.log,
) {
  const times: Time[] = [];
  const problems: string[] = [];
  const run = async <T>(name: string, work: () => Promise<T>): Promise<T> => {
    log(`\n== ${name}`);
    const from = performance.now();
    let failed = true;
    try {
      const result = await work();
      failed = false;
      return result;
    } catch (error) {
      problems.push(`${name}: ${describe(error)}`);
      log(`FAILED: ${describe(error)}`);
      throw error;
    } finally {
      const seconds = (performance.now() - from) / 1000;
      times.push({ name, seconds, failed });
    }
  };
  /** Goes on after a failure, because what comes next has to happen anyway. */
  const runAnyway = (name: string, work: () => Promise<unknown>) =>
    run(name, work).catch(() => {});

  let earlier: string[];
  try {
    earlier = await run("Look for an earlier trial", steps.findEarlier);
  } catch {
    // Nothing is made yet, and what is there may be somebody else's
    return { times, problems };
  }

  try {
    if (earlier.length > 0) {
      log(
        `An earlier trial stopped halfway and left this. Removing it first:\n${list(earlier)}`,
      );
      await run("Remove the earlier stage", steps.removeStage);
      await run("Remove the earlier registry", steps.removeRegistry);
    }
    await run("Build the image", steps.build);
    await run("Create the registry", steps.createRegistry);
    const first = await run("Push the image", () => steps.push("first"));
    await run("Create the stage behind CloudFront", steps.createStage);
    await run("Release the image", () => steps.release(first));
    await run("Check it", () => steps.check(first));
    const second = await run("Push a second image", () => steps.push("second"));
    if (second === first) throw new Error("The two images are the same");
    await run("Release the second image", () => steps.release(second));
    await run("Check the second image", () => steps.check(second));
    await run("Go back to the first image", steps.back);
    await run("Check the first image again", () => steps.check(first));
  } catch (error) {
    // `run` has noted it already, unless it isn't from a step
    if (problems.length === 0) problems.push(describe(error));
  }
  await runAnyway("Remove the stage", steps.removeStage);
  await runAnyway("Remove the registry", steps.removeRegistry);
  await runAnyway("Look for anything left", steps.checkNothingLeft);
  return { times, problems };
}

export const list = (lines: string[]) =>
  lines.map((line) => `  ${line}`).join("\n");

const minutes = (seconds: number) => {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/** The table at the end, which is also the summary of a workflow. In minutes and seconds. */
export function timeTable(times: Time[]) {
  const total = times.reduce((sum, { seconds }) => sum + seconds, 0);
  const rows = [
    ...times.map(({ name, seconds, failed }) => [
      name,
      minutes(seconds),
      failed ? "FAILED" : "ok",
    ]),
    ["Total", minutes(total), times.some((t) => t.failed) ? "FAILED" : "ok"],
  ];
  const wide = Math.max(...rows.map(([name = ""]) => name.length));
  return [
    `| ${"Step".padEnd(wide)} |  Time | Result |`,
    `| ${"-".repeat(wide)} | ----: | ------ |`,
    ...rows.map(
      ([name = "", time = "", result = ""]) =>
        `| ${name.padEnd(wide)} | ${time.padStart(5)} | ${result.padEnd(6)} |`,
    ),
  ].join("\n");
}
