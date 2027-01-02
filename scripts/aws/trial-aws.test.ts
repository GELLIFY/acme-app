import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { ecr } from "./images";
import { deleteRegistry } from "./remove-registry";
import { cfn, ssm } from "./shared";
import { deleteEmptyStack, deleteStack, findStack, planStack } from "./stack";
import { settingsPath, stackName, tagsFor } from "./stage-names";
import { stepsOnOwn, trialRegistry } from "./trial-aws";

// What keeps these commands away from what isn't theirs. AWS is a few stacks and settings in memory

const stage = "night-a";
const registry = trialRegistry(stage);
const place = { stage, registry, isLimited: false };
const secret = `${settingsPath(stage)}/BETTER_AUTH_SECRET`;

type Tags = { Key: string; Value: string }[];
/** An empty stack waits for the answer to a question, and only its change sets have tags. */
type Fake = { Tags: Tags } | { waiting: Tags[] };
type Input = {
  StackName: string;
  ChangeSetName: string;
  ResourceId: string;
  Names: string[];
  repositoryName: string;
  Tags: Tags;
};

/** AWS with these stacks and settings. Returns everything that the commands changed, in order. */
function fakeAws(
  stacks: Record<string, Fake>,
  settings: Record<string, Tags> = {},
) {
  const changed: string[] = [];
  const reads: Record<string, (input: Input) => unknown> = {
    DescribeStacksCommand: ({ StackName }) => {
      const stack = stacks[StackName];
      if (!stack) {
        const error = new Error(`Stack with id ${StackName} does not exist`);
        throw Object.assign(error, { name: "ValidationError" });
      }
      const about =
        "waiting" in stack
          ? { StackStatus: "REVIEW_IN_PROGRESS" }
          : { StackStatus: "CREATE_COMPLETE", Tags: stack.Tags };
      return { Stacks: [{ StackName, ...about }] };
    },
    ListChangeSetsCommand: ({ StackName }) => {
      const stack = stacks[StackName]!;
      const all = "waiting" in stack ? stack.waiting : [];
      return {
        Summaries: all.map((_, i) => ({ ChangeSetName: String(i) })),
      };
    },
    DescribeChangeSetCommand: ({ StackName, ChangeSetName }) => {
      const stack = stacks[StackName]!;
      const all = "waiting" in stack ? stack.waiting : [];
      return { Status: "CREATE_COMPLETE", Tags: all[Number(ChangeSetName)] };
    },
    GetParametersByPathCommand: () => ({
      Parameters: Object.keys(settings).map((Name) => ({ Name, Value: "x" })),
    }),
    ListTagsForResourceCommand: ({ ResourceId }) => ({
      TagList: settings[ResourceId],
    }),
  };
  const writes: Record<string, (input: Input) => string> = {
    CreateChangeSetCommand: ({ StackName, Tags }) => {
      stacks[StackName] ??= { waiting: [Tags] };
      return `ask about ${StackName}`;
    },
    DeleteChangeSetCommand: ({ StackName }) => `forget about ${StackName}`,
    DeleteStackCommand: ({ StackName }) => {
      delete stacks[StackName];
      return `delete stack ${StackName}`;
    },
    DeleteRepositoryCommand: ({ repositoryName }) =>
      `delete images ${repositoryName}`,
    DeleteParametersCommand: ({ Names }) => `delete ${Names.join(", ")}`,
  };
  const send = async (command: object) => {
    const { name } = command.constructor;
    const { input } = command as { input: Input };
    if (reads[name]) return reads[name](input);
    if (!writes[name]) throw new Error(`${name} is not expected`);
    changed.push(writes[name](input));
    return {};
  };
  for (const client of [cfn, ssm, ecr]) {
    spies.push(spyOn(client, "send").mockImplementation(send as never));
  }
  return changed;
}

const spies: { mockRestore: () => void }[] = [];
const { STAGE_REGISTRY } = process.env;
beforeEach(() => {
  process.env.STAGE_REGISTRY = registry;
  spies.push(spyOn(console, "log").mockImplementation(() => {}));
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  if (STAGE_REGISTRY === undefined) delete process.env.STAGE_REGISTRY;
  else process.env.STAGE_REGISTRY = STAGE_REGISTRY;
});

const ofTrial = `trial=${stage},repository=acme/app`;
const stageTags = (STAGE_TAGS: string) => tagsFor(stage, { STAGE_TAGS });
const registryTags = (STAGE_TAGS: string) => tagsFor(undefined, { STAGE_TAGS });

/** The five places where something of somebody else can have the trial's names. */
const places = (tags: string): Record<string, Parameters<typeof fakeAws>> => ({
  "the stage": [{ [stackName(stage)]: { Tags: stageTags(tags) } }],
  "the registry": [{ [registry]: { Tags: registryTags(tags) } }],
  "a question about the stage": [
    { [stackName(stage)]: { waiting: [stageTags(ofTrial), stageTags(tags)] } },
  ],
  "a question about the registry": [
    { [registry]: { waiting: [registryTags(ofTrial), registryTags(tags)] } },
  ],
  "a setting without a stage": [{}, { [secret]: stageTags(tags) }],
});

describe("what a trial finds under its names", () => {
  const steps = (find = async () => ({ byName: ["it"], byTag: ["arn"] })) =>
    stepsOnOwn(place, "acme/app", find);
  const names = ["findEarlier", "removeStage", "removeRegistry"] as const;

  for (const where of Object.keys(places(ofTrial))) {
    for (const name of names) {
      it(`stops ${name} and changes nothing when ${where} is somebody else's`, async () => {
        for (const [tags, reason] of [
          // A person made it with the same commands
          ["probe=1", "no trial made it"],
          [`trial=${stage},repository=acme/other`, "another repository"],
        ] as const) {
          const changed = fakeAws(...places(tags)[where]!);
          await expect(steps()[name]()).rejects.toThrow(reason);
          expect(changed).toEqual([]);
        }
      });
    }
  }

  it("says what an earlier trial of this repository left", async () => {
    for (const given of Object.values(places(ofTrial))) {
      const changed = fakeAws(...given);
      expect(await steps().findEarlier()).toEqual(["it", "arn"]);
      expect(changed).toEqual([]);
    }
  });

  it("removes the trial's own stage and registry, and nothing else", async () => {
    const changed = fakeAws(
      {
        [stackName(stage)]: { Tags: stageTags(ofTrial) },
        [registry]: { Tags: registryTags(ofTrial) },
        [stackName("staging")]: { Tags: tagsFor("staging", {}) },
      },
      { [secret]: stageTags(ofTrial) },
    );
    await steps().removeStage();
    expect(changed.splice(0)).toEqual([
      `delete stack ${stackName(stage)}`,
      `delete ${secret}`,
    ]);
    await steps().removeRegistry();
    expect(changed).toEqual([
      `delete images ${registry}`,
      `delete stack ${registry}`,
    ]);
  });

  it("removes the empty stacks of its own questions", async () => {
    const changed = fakeAws({
      [stackName(stage)]: { waiting: [stageTags(ofTrial)] },
      [registry]: { waiting: [registryTags(ofTrial)] },
    });
    await steps().removeStage();
    await steps().removeRegistry();
    expect(changed).toEqual([
      `delete stack ${stackName(stage)}`,
      `delete stack ${registry}`,
    ]);
  });
});

describe("the commands that delete a stack", () => {
  // Made by something else, that only has the same name
  const theirs = { Tags: [{ Key: "project", Value: "other" }] };

  it("stop at one that these commands didn't make", async () => {
    const changed = fakeAws({ [stackName(stage)]: theirs, [registry]: theirs });
    for (const purpose of [stage, undefined]) {
      await expect(findStack(purpose)).rejects.toThrow("didn't make");
      await expect(deleteStack(purpose)).rejects.toThrow("didn't make");
    }
    expect(changed).toEqual([]);
  });

  it("don't delete the images before they know whose the registry is", async () => {
    const changed = fakeAws({ [registry]: theirs });
    await expect(deleteRegistry()).rejects.toThrow("didn't make");
    expect(changed).toEqual([]);
  });

  it("take for empty only one that waits for an answer", async () => {
    const changed = fakeAws({
      [stackName(stage)]: { Tags: stageTags(ofTrial) },
      [registry]: { waiting: [] },
    });
    await deleteEmptyStack(stage);
    expect(changed).toEqual([]);
    await deleteEmptyStack();
    expect(changed).toEqual([`delete stack ${registry}`]);
  });

  it("leave an empty one from before, when the answer is no", async () => {
    const name = stackName(stage);
    for (const [before, after] of [
      [{}, [`forget about ${name}`, `delete stack ${name}`]],
      [{ [name]: { waiting: [] } }, [`forget about ${name}`]],
    ] as [Record<string, Fake>, string[]][]) {
      const changed = fakeAws(before);
      const plan = await planStack({ stage, tags: stageTags(ofTrial) });
      expect(changed.splice(0)).toEqual([`ask about ${name}`]);
      await plan!.discard();
      expect(changed).toEqual(after);
    }
  });
});
