import { describe, expect, it, spyOn } from "bun:test";
import type { Stack } from "@aws-sdk/client-cloudformation";

import {
  checkOwner,
  ownRepository,
  removeRegistry,
  whoUses,
} from "./remove-registry";
import { project } from "./shared";
import { stackName, tagsFor } from "./stage-names";

const registry = `${project}-images`;
const stack = (more: Partial<Stack>): Stack => ({
  StackName: "a",
  CreationTime: undefined,
  StackStatus: "CREATE_COMPLETE",
  ...more,
});

describe("removeRegistry", () => {
  const tags = (STAGE_TAGS = "") => tagsFor(undefined, { STAGE_TAGS });

  async function run({
    yes = false,
    there = true,
    owner = "repository=acme/app",
    users = [] as string[],
    answer = true,
  }) {
    const asked: string[] = [];
    let removed = false;
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await removeRegistry(yes, {
        repo: () => "acme/app",
        find: async () => (there ? stack({ Tags: tags(owner) }) : undefined),
        count: async () => 3,
        users: async () => users,
        ask: async (_question, wanted = "") => {
          asked.push(wanted);
          return answer;
        },
        remove: async () => {
          removed = true;
        },
      });
      return { asked, removed, said: log.mock.calls.flat().join("\n") };
    } catch (error) {
      return { asked, removed, said: String(error) };
    } finally {
      log.mockRestore();
    }
  }

  it("shows what it removes, and asks for its name", async () => {
    const { asked, removed, said } = await run({});
    expect(said).toContain(`${registry} forever, with 3 images`);
    expect(asked).toEqual([registry]);
    expect(removed).toBe(true);
  });

  it("changes nothing without a yes", async () => {
    const { removed, said } = await run({ answer: false });
    expect(removed).toBe(false);
    expect(said).toContain("Nothing changed.");
  });

  it("doesn't ask with --yes", async () => {
    expect(await run({ yes: true })).toMatchObject({
      asked: [],
      removed: true,
    });
  });

  it("refuses while a stage uses it, and names the stage", async () => {
    const { asked, removed, said } = await run({ yes: true, users: ["shop"] });
    expect(said).toContain("is in use by shop");
    expect({ asked, removed }).toEqual({ asked: [], removed: false });
  });

  it("refuses one of another repository", async () => {
    const other = { yes: true, owner: "repository=acme/other" };
    const { asked, removed, said } = await run(other);
    expect(said).toContain("belongs to another repository, acme/other");
    expect({ asked, removed }).toEqual({ asked: [], removed: false });
  });

  it("asks also with --yes when the registry doesn't say whose it is", async () => {
    const { asked, said } = await run({ yes: true, owner: "probe=1" });
    expect(said).toContain("doesn't say which repository");
    expect(asked).toEqual([registry]);
  });

  it("stops when there is none", async () => {
    const { removed, said } = await run({ there: false });
    expect(said).toContain("There is no registry");
    expect(removed).toBe(false);
  });
});

describe("whoUses", () => {
  const image = (name: string) =>
    `1.dkr.ecr.eu-central-1.amazonaws.com/${name}`;
  const digest = "sha256:12";
  const first = (name: string) => [
    { ParameterKey: "Image", ParameterValue: `${image(name)}@${digest}` },
  ];
  async function* list(...stacks: Partial<Stack>[]) {
    for (const one of stacks) yield stack(one);
  }

  it("finds the stages that were created from it, whatever project they are of", async () => {
    const stacks = list(
      { StackName: "ours", Parameters: first(registry) },
      { StackName: "other", Parameters: first(`${registry}-images`) },
      { StackName: "longer", Parameters: first(`x-${registry}`) },
      { StackName: "no-stage" },
    );
    expect(await whoUses(registry, stacks, async () => [])).toEqual(["ours"]);
  });

  it("finds a stage that runs, or can go back to, an image released later from it", async () => {
    const Tags = tagsFor("a", {});
    const made = {
      StackName: stackName("a"),
      Tags,
      Parameters: first(`not-${registry}`),
    };
    const uses = (uris: (string | undefined)[]) =>
      whoUses(registry, list(made), async (name) =>
        name === stackName("a") ? uris : [],
      );
    expect(await uses([undefined, `${image(registry)}:tag`])).toEqual([
      stackName("a"),
    ]);
    expect(await uses([undefined, `${image(`not-${registry}`)}:t`])).toEqual(
      [],
    );
  });
});

describe("whose a registry is", () => {
  const tag = (Value: string) => [{ Key: "repository", Value }];

  // Not "Acme", which the command that names a new project replaces
  it("compares without upper and lower case, as GitHub does", () => {
    expect(checkOwner("It", tag("Octo/Repo"), "octo/repo")).toBe(true);
    expect(checkOwner("It", [], "acme/app")).toBe(false);
    expect(() => checkOwner("It", tag("acme/app2"), "acme/app")).toThrow(
      "Nothing changed",
    );
  });

  it("takes this repository from the workflow, or from gh", () => {
    const run = () => "acme/clone";
    expect(ownRepository({ GITHUB_REPOSITORY: "acme/app" }, run)).toBe(
      "acme/app",
    );
    expect(ownRepository({}, run)).toBe("acme/clone");
  });
});
