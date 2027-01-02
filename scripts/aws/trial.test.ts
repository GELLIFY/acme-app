import { describe, expect, it } from "bun:test";

import { project } from "./shared";
import { stackName, tagsFor } from "./stage-names";
import {
  checkTrial,
  runTrial,
  type Steps,
  timeTable,
  trialNames,
} from "./trial";
import { checkTrialTags, trialEnvironment, trialRegistry } from "./trial-aws";

/** Steps that only note that they ran. `broken` ones fail, each time or the first time only. */
function fakeSteps(broken: string[] = [], earlier: string[] = []) {
  const ran: string[] = [];
  const step =
    <T>(name: string, answer: T) =>
    async () => {
      ran.push(name);
      if (broken.includes(name)) throw new Error(`${name} is broken`);
      return answer;
    };
  const steps: Steps = {
    findEarlier: step("findEarlier", earlier),
    build: step("build", undefined),
    createRegistry: step("createRegistry", undefined),
    push: (image) => step(`push ${image}`, image)(),
    createStage: step("createStage", undefined),
    release: (digest) => step(`release ${digest}`, undefined)(),
    check: (digest) =>
      step(
        `check ${digest}${ran.includes("back") ? " again" : ""}`,
        undefined,
      )(),
    back: step("back", undefined),
    removeStage: step("removeStage", undefined),
    removeRegistry: step("removeRegistry", undefined),
    checkNothingLeft: step("checkNothingLeft", undefined),
  };
  const said: string[] = [];
  return { steps, ran, said, log: (line: string) => void said.push(line) };
}

const trying = [
  "findEarlier",
  "build",
  "createRegistry",
  "push first",
  "createStage",
  "release first",
  "check first",
  "push second",
  "release second",
  "check second",
  "back",
  "check first again",
];
const removing = ["removeStage", "removeRegistry", "checkNothingLeft"];

describe("runTrial", () => {
  it("does everything in this order, and nothing twice", async () => {
    const { steps, ran, log } = fakeSteps();
    const { times, problems } = await runTrial(steps, log);
    expect(ran).toEqual([...trying, ...removing]);
    expect(problems).toEqual([]);
    expect(times).toHaveLength(ran.length);
  });

  it.each(trying.slice(1))(
    "removes everything when this fails, and then fails: %s",
    async (broken) => {
      const { steps, ran, log } = fakeSteps([broken]);
      const { times, problems } = await runTrial(steps, log);
      const until = trying.slice(0, trying.indexOf(broken) + 1);
      expect(ran).toEqual([...until, ...removing]);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toEndWith(`: ${broken} is broken`);
      expect(times.filter((t) => t.failed)).toHaveLength(1);
    },
  );

  it.each(removing)(
    "goes on removing when this fails, and then fails: %s",
    async (broken) => {
      const { steps, ran, log } = fakeSteps([broken]);
      const { problems } = await runTrial(steps, log);
      expect(ran).toEqual([...trying, ...removing]);
      expect(problems).toHaveLength(1);
    },
  );

  it("reports the failure and also what it couldn't remove", async () => {
    const { steps, log } = fakeSteps(["release first", "removeStage"]);
    const { problems } = await runTrial(steps, log);
    expect(problems.join()).toContain("release first is broken");
    expect(problems.join()).toContain("removeStage is broken");
  });

  it("removes what an earlier trial left before it makes anything, and says so", async () => {
    const { steps, ran, said, log } = fakeSteps([], ["the old database"]);
    const { problems } = await runTrial(steps, log);
    expect(ran).toEqual([
      "findEarlier",
      "removeStage",
      "removeRegistry",
      ...trying.slice(1),
      ...removing,
    ]);
    expect(said.join("\n")).toContain("An earlier trial stopped halfway");
    expect(said.join("\n")).toContain("the old database");
    expect(problems).toEqual([]);
  });

  it("touches nothing when it can't tell whose the earlier one is", async () => {
    const { steps, ran, log } = fakeSteps(["findEarlier"]);
    const { problems } = await runTrial(steps, log);
    expect(ran).toEqual(["findEarlier"]);
    expect(problems).toHaveLength(1);
  });

  it("fails when the second image is the first one, because back would prove nothing", async () => {
    const { steps, ran, log } = fakeSteps();
    steps.push = async () => "same";
    const { problems } = await runTrial(steps, log);
    expect(problems).toEqual(["The two images are the same"]);
    expect(ran.slice(-3)).toEqual(removing);
  });
});

it("timeTable shows each step, its time, what failed and the total", () => {
  const table = timeTable([
    { name: "Build", seconds: 61.4, failed: false },
    { name: "Release", seconds: 5, failed: true },
  ]);
  expect(table.split("\n").map((line) => line.replace(/ +/g, " "))).toEqual([
    "| Step | Time | Result |",
    "| ------- | ----: | ------ |",
    "| Build | 1:01 | ok |",
    "| Release | 0:05 | FAILED |",
    "| Total | 1:06 | FAILED |",
  ]);
});

describe("the names of a trial", () => {
  it("accepts only its own prefix, and never staging or production", () => {
    expect(checkTrial("night-main")).toBe("night-main");
    for (const name of [
      "",
      "staging",
      "production",
      "preview",
      "night",
      "nightly",
      "try-night-1",
      "Night-1",
    ]) {
      expect(() => checkTrial(name)).toThrow("can't be a trial");
    }
    // Good prefix, but no name for a stage
    for (const name of ["night-", "night--a", "night-images", "night-A"]) {
      expect(() => checkTrial(name)).toThrow();
    }
    expect(() => checkTrial(`night-${"a".repeat(15)}`)).toThrow();
  });

  it("starts the stage and the registry alike, and never like the project's own", () => {
    expect(trialNames).toBe(`${project}-stage-night-`);
    expect(stackName("night-a")).toStartWith(trialNames);
    expect(trialRegistry("night-a")).toBe(`${project}-stage-night-a-images`);
  });
});

describe("trialEnvironment", () => {
  it("has the trial's own registry, and adds whose it is to the tags", () => {
    const wanted = {
      STAGE_REGISTRY: trialRegistry("night-a"),
      STAGE_TAGS: "probe=1,trial=night-a,repository=acme/app",
    };
    const given = { STAGE_TAGS: "probe=1" };
    expect(trialEnvironment("night-a", "acme/app", given)).toEqual(wanted);
    expect(
      trialEnvironment("night-a", "acme/app", { ...given, ...wanted }),
    ).toMatchObject({ STAGE_REGISTRY: wanted.STAGE_REGISTRY });
  });

  it("refuses another registry, such as the project's", () => {
    const given = { STAGE_REGISTRY: `${project}-images` };
    expect(() => trialEnvironment("night-a", "acme/app", given)).toThrow(
      "has a registry of its own",
    );
  });
});

describe("checkTrialTags", () => {
  // Not "Acme", which the command that names a new project replaces
  const whose = { stage: "night-a", repo: "octo/repo" };
  const check = (STAGE_TAGS: string) =>
    checkTrialTags("The stage", tagsFor("night-a", { STAGE_TAGS }), whose);

  it("goes on with what a trial of this repository made", () => {
    expect(() =>
      check("trial=night-a,repository=Octo/Repo,probe=1"),
    ).not.toThrow();
  });

  it("refuses what is another repository's, or a person's", () => {
    expect(() => check("trial=night-a,repository=acme/other")).toThrow(
      "belongs to another repository, acme/other",
    );
    for (const tags of ["probe=1", "trial=night-a", "repository=octo/repo"]) {
      expect(() => check(tags)).toThrow("no trial made it");
    }
    expect(() => checkTrialTags("A", undefined, whose)).toThrow("no trial");
  });
});
