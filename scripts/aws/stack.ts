import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import {
  CreateChangeSetCommand,
  DeleteChangeSetCommand,
  DeleteStackCommand,
  DescribeChangeSetCommand,
  DescribeStackEventsCommand,
  DescribeStacksCommand,
  ExecuteChangeSetCommand,
  ListChangeSetsCommand,
  type Parameter,
  type Stack,
  type Tag,
  waitUntilChangeSetCreateComplete,
  waitUntilStackCreateComplete,
  waitUntilStackDeleteComplete,
  waitUntilStackUpdateComplete,
} from "@aws-sdk/client-cloudformation";
import { describeChange } from "./setup";
import { cfn } from "./shared";
import { checkOurs, nameOf, type Purpose } from "./stage-names";

const waiting = { client: cfn, minDelay: 2, maxDelay: 5, maxWaitTime: 1800 };

/** Asks a person, who has to type `wanted`. */
export async function confirm(question: string, wanted = "yes") {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const answer = await Promise.race([
    prompt.question(`${question} Type ${wanted}: `),
    // Without a terminal nobody can answer, and the question would wait forever
    new Promise<string>((resolve) => prompt.once("close", () => resolve(""))),
  ]);
  prompt.close();
  return answer.trim() === wanted;
}

/** What AWS has under a name, whoever made it. */
export async function describeStack(StackName: string) {
  const { Stacks } = await cfn
    .send(new DescribeStacksCommand({ StackName }))
    .catch((error) => {
      if (String(error).includes("does not exist")) return { Stacks: [] };
      throw error;
    });
  return Stacks?.[0];
}

/** A question that nobody answered leaves a stack with nothing in it. AWS shows no tags for it. */
const isEmpty = (stack?: Stack) => stack?.StackStatus === "REVIEW_IN_PROGRESS";

/**
 * The stack for a purpose, by default the registry. Undefined when there is none. Every
 * command finds its stack here, so none of them gets one that something else made.
 */
export async function findStack(purpose?: Purpose) {
  const stack = await describeStack(nameOf(purpose));
  if (isEmpty(stack)) return undefined;
  checkOurs(stack, purpose);
  return stack;
}

/**
 * The change sets that wait for an answer in an empty stack, or undefined when there is no such stack.
 * They have the tags that the stack would get, so they say whose it is.
 */
export async function findWaitingChanges(purpose?: Purpose) {
  const StackName = nameOf(purpose);
  if (!isEmpty(await describeStack(StackName))) return undefined;
  const { Summaries = [] } = await cfn.send(
    new ListChangeSetsCommand({ StackName }),
  );
  return Promise.all(
    Summaries.map(({ ChangeSetName }) =>
      cfn.send(new DescribeChangeSetCommand({ StackName, ChangeSetName })),
    ),
  );
}

/** Deletes an empty stack, if there is one. Look at whose it is first. */
export async function deleteEmptyStack(purpose?: Purpose) {
  const StackName = nameOf(purpose);
  if (!isEmpty(await describeStack(StackName))) return;
  await cfn.send(new DeleteStackCommand({ StackName }));
  await waitUntilStackDeleteComplete(waiting, { StackName });
}

/**
 * Asks AWS what would change in a stack, without changing it. Returns undefined when nothing would.
 * Without a template it keeps the one the stack has.
 */
export async function planStack(change: {
  /** What the stack is for, by default the registry. */
  stage?: Purpose;
  template?: string;
  parameters?: Parameter[];
  tags: Tag[];
}) {
  const name = nameOf(change.stage);
  const stack = { StackName: name };
  const existing = await findStack(change.stage);
  if (existing && !/^(CREATE|UPDATE.*)_COMPLETE$/.test(existing.StackStatus!)) {
    throw new Error(
      `The stack ${name} is ${existing.StackStatus}. Look at it in CloudFormation first`,
    );
  }
  const wasEmpty = isEmpty(await describeStack(name));
  const set = { ...stack, ChangeSetName: `change-${Date.now()}` };
  const discard = async () => {
    await cfn.send(new DeleteChangeSetCommand(set));
    // The question alone has created an empty one. One from before may be somebody else's
    if (!existing && !wasEmpty) await cfn.send(new DeleteStackCommand(stack));
  };
  await cfn.send(
    new CreateChangeSetCommand({
      ...set,
      ChangeSetType: existing ? "UPDATE" : "CREATE",
      ...(change.template
        ? { TemplateBody: readFileSync(change.template, "utf8") }
        : { UsePreviousTemplate: true }),
      // Named, because the role for GitHub has a name that the workflow knows
      Capabilities: ["CAPABILITY_NAMED_IAM"],
      Parameters: change.parameters,
      Tags: change.tags,
    }),
  );
  try {
    await waitUntilChangeSetCreateComplete(waiting, set);
  } catch (error) {
    const { StatusReason = "" } = await cfn.send(
      new DescribeChangeSetCommand(set),
    );
    await discard();
    if (/didn't contain changes|No updates/.test(StatusReason)) return;
    throw new Error(StatusReason || String(error));
  }
  const { Changes = [] } = await cfn.send(new DescribeChangeSetCommand(set));
  return {
    lines: Changes.map(({ ResourceChange }) =>
      describeChange(ResourceChange, Changes),
    ),
    discard,
    apply: async () => {
      await cfn.send(new ExecuteChangeSetCommand(set));
      const done = existing
        ? waitUntilStackUpdateComplete
        : waitUntilStackCreateComplete;
      try {
        await done(waiting, stack);
      } catch (error) {
        const reasons = await failures(name);
        // AWS has undone everything and only the empty stack is left, which can't be used again
        const { StackStatus } = (await findStack(change.stage)) ?? {};
        if (StackStatus === "ROLLBACK_COMPLETE")
          await deleteStack(change.stage);
        throw new Error(
          `AWS couldn't change ${name}:\n${reasons.join("\n") || String(error)}`,
        );
      }
    },
  };
}

/** Why the last change failed. AWS lists the newest events first. */
async function failures(StackName: string) {
  const { StackEvents = [] } = await cfn.send(
    new DescribeStackEventsCommand({ StackName }),
  );
  const start = StackEvents.findIndex(
    (e) =>
      e.ResourceType === "AWS::CloudFormation::Stack" &&
      /^(CREATE|UPDATE|DELETE)_IN_PROGRESS$/.test(e.ResourceStatus ?? ""),
  );
  return StackEvents.slice(0, start < 0 ? undefined : start)
    .filter(
      (e) =>
        e.ResourceStatus?.endsWith("_FAILED") &&
        !e.ResourceStatusReason?.includes("cancelled"),
    )
    .map((e) => `${e.LogicalResourceId}: ${e.ResourceStatusReason}`);
}

export async function deleteStack(purpose?: Purpose) {
  const StackName = nameOf(purpose);
  // Checks whose it is
  await findStack(purpose);
  await cfn.send(new DeleteStackCommand({ StackName }));
  try {
    await waitUntilStackDeleteComplete(waiting, { StackName });
  } catch (error) {
    const reasons = await failures(StackName);
    throw new Error(
      `AWS couldn't delete ${StackName}:\n${reasons.join("\n") || String(error)}`,
    );
  }
}

/** A value the stack tells about what it made. */
export const output = ({ Outputs }: Stack, key: string) => {
  const value = Outputs?.find((o) => o.OutputKey === key)?.OutputValue;
  if (!value) throw new Error(`The stack has no ${key}. Run "up" again`);
  return value;
};
