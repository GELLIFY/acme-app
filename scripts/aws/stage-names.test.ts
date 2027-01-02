import { describe, expect, it } from "bun:test";
import type { Stack } from "@aws-sdk/client-cloudformation";

import { project } from "./shared";
import {
  checkDigest,
  checkDown,
  checkOurs,
  isOurs,
  isSure,
  registryName,
  settingsPath,
  stackName,
  stageParameters,
  tagsFor,
} from "./stage-names";

describe("stackName", () => {
  it("keeps a stage apart from production, the previews and other stages", () => {
    expect(stackName("production")).toBe(`${project}-stage-production`);
    expect(stackName("preview-1")).toBe(`${project}-stage-preview-1`);
    expect(settingsPath("staging")).toBe(`/${project}-stage-staging`);
  });

  it("refuses what AWS would refuse halfway", () => {
    for (const name of [
      "",
      "Staging",
      "1st",
      "a--b",
      "a-",
      "a_b",
      "a b",
      "a/b",
      "--yes",
      "a".repeat(21),
    ]) {
      expect(() => stackName(name)).toThrow("can't be a stage");
    }
  });
});

describe("tagsFor", () => {
  it("names the project and the stage", () => {
    expect(tagsFor("staging", {})).toEqual([
      { Key: "project", Value: project },
      { Key: "kind", Value: "stage" },
      { Key: "stage", Value: "staging" },
    ]);
    expect(tagsFor(undefined, {})).toEqual([
      { Key: "project", Value: project },
      { Key: "kind", Value: "registry" },
    ]);
  });

  it("adds more, but never changes those", () => {
    expect(tagsFor("a", { STAGE_TAGS: "probe=1,team=x" }).slice(3)).toEqual([
      { Key: "probe", Value: "1" },
      { Key: "team", Value: "x" },
    ]);
    for (const own of ["project=b", "kind=registry", "stage=b"]) {
      expect(() => tagsFor("a", { STAGE_TAGS: own })).toThrow("can't");
    }
    expect(() => tagsFor("a", { STAGE_TAGS: "probe" })).toThrow("key=value");
  });
});

describe("registryName", () => {
  it("is one for every stage, or the one asked for", () => {
    expect(registryName({})).toBe(`${project}-images`);
    // Never this project's own name, which is refused
    const other = `try-${project}-images`;
    expect(registryName({ STAGE_REGISTRY: other })).toBe(other);
  });

  it("is never the project's own stack or a stage", () => {
    for (const name of [
      project,
      stackName("production"),
      stackName("try-1"),
      "images",
      "Try-images",
      "a--images",
    ]) {
      expect(() => registryName({ STAGE_REGISTRY: name })).toThrow("can't be");
    }
    // Also in a project with such a name
    expect(() =>
      registryName({ STAGE_REGISTRY: "my-images" }, "my-images"),
    ).toThrow("can't be");
    expect(() => stackName("images")).toThrow("images");
    expect(() => stackName("try-images")).toThrow("images");
  });
});

describe("whose a stack is", () => {
  // Never this project's own name, whatever that is
  const other = `not-${project}`;
  const tags = (pairs: Record<string, string>) =>
    Object.entries(pairs).map(([Key, Value]) => ({ Key, Value }));

  it("lets a command create one that doesn't exist", () => {
    expect(() => checkOurs(undefined, "a")).not.toThrow();
    expect(() => checkOurs(undefined)).not.toThrow();
  });

  it("goes on with one it made for the same purpose, whatever else it has", () => {
    const more = { STAGE_TAGS: "probe=1" };
    expect(() => checkOurs({ Tags: tagsFor("a", more) }, "a")).not.toThrow();
    expect(() => checkOurs({ Tags: tagsFor(undefined, more) })).not.toThrow();
  });

  it("refuses every other one", () => {
    const own = { project, kind: "stage", stage: "a" };
    const others = [
      undefined,
      [],
      // infra/template.yaml
      tags({ project }),
      tags({ project, stage: "a" }),
      tags({ ...own, stage: "b" }),
      tags({ ...own, project: other }),
      tagsFor(undefined, {}),
    ];
    for (const Tags of others) {
      expect(isOurs(Tags, "a")).toBe(false);
      expect(() => checkOurs({ Tags }, "a")).toThrow("Nothing changed");
    }
  });

  it("never takes a stage, or the project's own stack, for the registry", () => {
    for (const Tags of [
      undefined,
      tags({ project }),
      tagsFor("a", {}),
      tags({ project: other, kind: "registry" }),
    ]) {
      expect(() => checkOurs({ Tags })).toThrow("Nothing changed");
    }
  });
});

it("takes only a digest, never a tag", () => {
  const digest = `sha256:${"0a".repeat(32)}`;
  expect(checkDigest(digest)).toBe(digest);
  for (const wrong of ["", "latest", "sha256:12", digest.toUpperCase()]) {
    expect(() => checkDigest(wrong)).toThrow("is not a digest");
  }
});

describe("checkDown", () => {
  it("refuses staging and production unless their own flag is there", () => {
    for (const stage of ["staging", "production"]) {
      expect(() => checkDown(stage, [])).toThrow("is protected");
      expect(() => checkDown(stage, ["--yes"])).toThrow("is protected");
      expect(() => checkDown(stage, [`--even-${stage}`])).not.toThrow();
    }
    expect(() => checkDown("staging", ["--even-production"])).toThrow();
  });

  it("lets other stages go", () => {
    expect(() => checkDown("try-1", [])).not.toThrow();
  });

  it("goes on without asking only with --yes, and never for those two", () => {
    expect(isSure("try-1", [])).toBe(false);
    expect(isSure("try-1", ["--yes"])).toBe(true);
    for (const stage of ["staging", "production"]) {
      expect(isSure(stage, ["--yes", `--even-${stage}`])).toBe(false);
    }
  });
});

describe("stageParameters", () => {
  const keep = (ParameterKey: string) => ({
    ParameterKey,
    UsePreviousValue: true,
  });
  const set = (ParameterKey: string, ParameterValue: string) => ({
    ParameterKey,
    ParameterValue,
  });
  const stack = (...names: string[]) =>
    ({ Parameters: names.map((name) => set(name, "old")) }) as Stack;

  it("gives a new stage only what it is told", () => {
    expect(stageParameters(undefined, { Image: "a" })).toEqual([
      set("Image", "a"),
    ]);
  });

  it("keeps the role for GitHub and the image when a change doesn't name them", () => {
    const now = stack("Image", "Protected", "GitHubSubject", "Registry");
    expect(stageParameters(now, { Protected: "true" })).toEqual([
      keep("Image"),
      keep("GitHubSubject"),
      keep("Registry"),
      set("Protected", "true"),
    ]);
  });

  // AWS refuses to keep a value that the stack never had
  it("names nothing that an older stack doesn't have", () => {
    expect(
      stageParameters(stack("Image", "Protected"), { Protected: "false" }),
    ).toEqual([keep("Image"), set("Protected", "false")]);
  });
});
