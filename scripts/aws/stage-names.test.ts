import { describe, expect, it } from "bun:test";

import { project } from "./shared";
import {
  checkDigest,
  checkDown,
  registryName,
  settingsPath,
  stackName,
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
      { Key: "stage", Value: "staging" },
    ]);
    expect(tagsFor(undefined, {})).toEqual([
      { Key: "project", Value: project },
    ]);
  });

  it("adds more, but never changes those two", () => {
    expect(tagsFor("a", { STAGE_TAGS: "probe=1,team=x" }).slice(2)).toEqual([
      { Key: "probe", Value: "1" },
      { Key: "team", Value: "x" },
    ]);
    expect(() => tagsFor("a", { STAGE_TAGS: "stage=b" })).toThrow("can't");
    expect(() => tagsFor("a", { STAGE_TAGS: "probe" })).toThrow("key=value");
  });
});

it("uses one registry for every stage, or the one asked for", () => {
  expect(registryName({})).toBe(`${project}-images`);
  expect(registryName({ STAGE_REGISTRY: "other" })).toBe("other");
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
});
