import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { PassThrough } from "node:stream";
import type { Change, ResourceChange } from "@aws-sdk/client-cloudformation";

import { setUp } from "./setup";
import { cfn, project } from "./shared";

const part = (LogicalResourceId: string, change: ResourceChange): Change => ({
  ResourceChange: { LogicalResourceId, ResourceType: "AWS::X", ...change },
});
const removed = part("Old", { Action: "Remove", PolicyAction: "Delete" });
const added = part("New", { Action: "Add" });
const changed = part("Same", { Action: "Modify", Replacement: "False" });

/** What GitHub answers to the two questions about the repository. */
const gh = (args: string[]) =>
  args[0] === "repo" ? "acme/app" : "repo:acme/app";

const { stdin, argv } = process;
const spies: { mockRestore: () => void }[] = [];
let printed: string[] = [];
beforeEach(() => {
  printed = [];
  const print = (text: unknown) => void printed.push(String(text));
  spies.push(
    spyOn(console, "log").mockImplementation(print),
    spyOn(process.stdout, "write").mockImplementation(((text: unknown) => {
      print(text);
      return true;
    }) as never),
  );
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
  process.argv = argv;
});

/**
 * Runs the setup on a stack that AWS would change like this, with what comes in on stdin before it
 * ends. Returns what it asked AWS to do with the plan, and what a person had read by then.
 */
async function run(
  changes: Change[],
  typed: string,
  { flags = [] as string[] } = {},
) {
  const input = new PassThrough();
  input.end(typed);
  Object.defineProperty(process, "stdin", { value: input, configurable: true });
  process.argv = [...argv.slice(0, 2), "setup", ...flags];

  const done: string[] = [];
  let read = "";
  const send = async (command: { constructor: { name: string } }) => {
    switch (command.constructor.name) {
      case "DescribeStacksCommand":
        return { Stacks: [{ StackStatus: "UPDATE_COMPLETE" }] };
      case "CreateChangeSetCommand":
        return {};
      case "DescribeChangeSetCommand":
        return { Status: "CREATE_COMPLETE", Changes: changes };
      case "ExecuteChangeSetCommand":
      case "DeleteChangeSetCommand":
        done.push(command.constructor.name.replace("ChangeSetCommand", ""));
        read = printed.join("\n");
        return {};
      default:
        throw new Error(`${command.constructor.name} is not expected`);
    }
  };
  spies.push(spyOn(cfn, "send").mockImplementation(send as never));
  await setUp(gh as never);
  return { done, read, asked: printed.some((text) => text.includes("Type ")) };
}

describe("setUp with a plan that deletes something", () => {
  // Wherever the deletion is in the list
  const plans = [
    [removed, added, changed],
    [added, removed, changed],
    [added, changed, removed],
  ];

  it("goes on with the name of the stack, after showing every change", async () => {
    for (const plan of plans) {
      printed = [];
      const { done, read } = await run(plan, `${project}\n`);
      expect(done).toEqual(["Execute"]);
      expect(read).toContain(`The stack ${project} would change:`);
      for (const line of [
        "Remove  Old  AWS::X",
        "Add     New  AWS::X",
        "Modify  Same  AWS::X",
      ]) {
        expect(read).toContain(line);
      }
      expect(read).toContain(`Type ${project}: `);
    }
  });

  it.each([
    ["yes", "yes\n"],
    ["no", "no\n"],
    ["another name", `${project}-2\n`],
    ["an empty line", "\n"],
    ["no answer, as without a terminal", ""],
  ])("changes nothing and deletes the plan after %s", async (_, typed) => {
    for (const plan of plans) {
      for (const flags of [[], ["--yes"]]) {
        const { done } = await run(plan, typed, { flags });
        expect(done).toEqual(["Delete"]);
        expect(printed).toContain("Nothing changed.");
      }
    }
  });
});

it("shows that a version goes with its function", async () => {
  const api = part("Api", {
    Action: "Remove",
    PhysicalResourceId: "app",
    ResourceType: "AWS::Lambda::Function",
  });
  const version = part("FirstVersion", {
    Action: "Remove",
    PhysicalResourceId: "arn:aws:lambda:eu-central-1:123:function:app:1",
    PolicyAction: "Retain",
    ResourceType: "AWS::Lambda::Version",
  });
  const { read } = await run([version, api], "");
  expect(read).toContain("AWS::Lambda::Version  GOES WITH ITS FUNCTION");
});

describe("setUp with a plan that deletes nothing", () => {
  const plan = [added, changed];

  it("asks for yes", async () => {
    expect(await run(plan, "yes\n")).toMatchObject({
      done: ["Execute"],
      asked: true,
    });
    expect((await run(plan, "")).done).toEqual(["Delete"]);
    expect((await run(plan, "no\n")).done).toEqual(["Delete"]);
  });

  it("takes --yes for an answer, and still shows the plan", async () => {
    const { done, read, asked } = await run(plan, "", { flags: ["--yes"] });
    expect(done).toEqual(["Execute"]);
    expect(asked).toBe(false);
    expect(read).toContain("Add     New  AWS::X");
  });
});
