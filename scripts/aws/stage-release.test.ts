import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { letIn, readFront } from "@/server/front";
import * as shared from "./shared";
import { stackName, tagsFor } from "./stage-names";
import { back, release, showRunning } from "./stage-release";
import { appVariables } from "./stage-settings";

const { cfn, lambda, ssm } = shared;
const stage = "try-1";
const ORIGIN_SECRET = "the secret";
const functionAddress = "https://a.lambda-url.eu-central-1.on.aws";
const site = "https://a.cloudfront.net";
const digestOf = (letter: string) => `sha256:${letter.repeat(64)}`;
/** Each has an app that asks for the secret, apart from the last one, which doesn't know it. */
const [now, before, open] = ["a", "b", "0"].map(digestOf) as [
  string,
  string,
  string,
];

type Variables = Record<string, string>;
type Version = { digest: string; variables: Variables };

/** What the app of a version answers to a request with these headers. */
const answer = ({ digest, variables }: Version, headers: HeadersInit) =>
  digest === open || letIn(readFront(variables), new Headers(headers), "::1")
    ? { status: 200, body: '{"status":"ok"}' }
    : { status: 403, body: "Forbidden" };

/**
 * A stage on AWS, as far as these commands use it: a stack, its settings, and a function whose alias
 * says which version visitors get. `asked` has the secret that each direct question sent.
 */
function fakeStage(options: {
  cloudFront: boolean;
  settings?: Variables;
  versions: Record<string, Version>;
  live: string;
  history: string;
}) {
  const { cloudFront, versions, settings = {} } = options;
  const alias = { FunctionVersion: options.live, Description: options.history };
  let latest: Version = versions[options.live]!;
  const asked: (string | undefined)[] = [];

  const stack = {
    StackName: stackName(stage),
    StackStatus: "UPDATE_COMPLETE",
    Tags: tagsFor(stage, {}),
    Outputs: Object.entries({
      Address: `${functionAddress}/`,
      DatabaseHost: "db",
      ...(cloudFront && { Site: site }),
    }).map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue })),
  };
  const parameters = Object.entries(settings).map(([name, Value]) => ({
    Name: `/${stackName(stage)}/${name}`,
    Value,
  }));

  type Input = {
    Qualifier?: string;
    Environment: { Variables: Variables };
    ImageUri: string;
    FunctionVersion: string;
    Description: string;
    Payload: string;
  };
  const calls: Record<string, (input: Input) => unknown> = {
    DescribeStacksCommand: () => ({ Stacks: [stack] }),
    GetParametersByPathCommand: () => ({ Parameters: parameters }),
    GetAliasCommand: () => ({ ...alias }),
    GetFunctionCommand: ({ Qualifier }) => ({
      Code: { ResolvedImageUri: `registry@${versions[Qualifier!]!.digest}` },
      Configuration: {
        Environment: { Variables: versions[Qualifier!]!.variables },
      },
    }),
    GetFunctionConfigurationCommand: () => ({
      State: "Active",
      LastUpdateStatus: "Successful",
      Environment: { Variables: latest.variables },
      CodeSha256: latest.digest.slice("sha256:".length),
    }),
    UpdateFunctionConfigurationCommand: ({ Environment }) => {
      latest = { ...latest, variables: Environment.Variables };
      return {};
    },
    UpdateFunctionCodeCommand: ({ ImageUri }) => {
      latest = { ...latest, digest: ImageUri.split("@")[1]! };
      return {};
    },
    PublishVersionCommand: () => {
      const Version = String(Object.keys(versions).length + 1);
      versions[Version] = latest;
      return { Version };
    },
    UpdateAliasCommand: ({ FunctionVersion, Description }) =>
      Object.assign(alias, { FunctionVersion, Description }),
    InvokeCommand: ({ Qualifier, Payload }) => {
      const { headers } = JSON.parse(Payload) as { headers: Variables };
      asked.push(headers["x-origin-secret"]);
      const { status, body } = answer(versions[Qualifier!]!, headers);
      const text = `{"statusCode":${status}}${"\0".repeat(8)}${body}`;
      return { Payload: { transformToString: () => text } };
    },
  };
  const send = async (command: object) => {
    const call = calls[command.constructor.name];
    if (!call) throw new Error(`${command.constructor.name} is not expected`);
    return call((command as { input: Input }).input);
  };
  for (const client of [cfn, lambda, ssm]) {
    spies.push(spyOn(client, "send").mockImplementation(send as never));
  }
  // What a visitor gets at one of the two addresses
  const visit = (address: string) =>
    answer(
      versions[alias.FunctionVersion]!,
      address === site ? { "x-origin-secret": ORIGIN_SECRET } : {},
    );
  spies.push(
    spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
      const { status, body } = visit(new URL(url).origin);
      return new Response(body, { status });
    }) as never),
  );
  return { alias, asked, versions, visit };
}

const spies: { mockRestore: () => void }[] = [];
beforeEach(() => {
  // Waits by moving the clock, so giving up after two minutes takes no time either
  let now = Date.now();
  spies.push(
    spyOn(Date, "now").mockImplementation(() => now),
    spyOn(shared, "sleep").mockImplementation(async (ms) => void (now += ms)),
    spyOn(console, "log").mockImplementation(() => {}),
  );
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

/** A version as a release makes it on a stage with CloudFront, or as one made it before. */
const version = (digest: string, { cloudFront = true } = {}): Version => ({
  digest,
  variables: appVariables(cloudFront ? { ORIGIN_SECRET } : {}, {
    stage,
    digest,
    cloudFront,
    address: cloudFront ? site : functionAddress,
    host: "db",
  }),
});
const closed = { cloudFront: true, settings: { ORIGIN_SECRET } };

describe("back on a stage with CloudFront", () => {
  it("gives visitors the earlier version itself when it has the settings of today", async () => {
    const { alias, versions } = fakeStage({
      ...closed,
      versions: { 1: version(before), 2: version(now) },
      live: "2",
      history: "Before this: 1",
    });
    await back("123", stage);
    expect(alias).toEqual({
      FunctionVersion: "1",
      Description: "Before this: nothing",
    });
    expect(Object.keys(versions)).toEqual(["1", "2"]);
  });

  it("makes a new version of an image from before CloudFront, so the stage stays closed", async () => {
    const { alias, asked, versions, visit } = fakeStage({
      ...closed,
      versions: {
        1: version(before, { cloudFront: false }),
        2: version(now),
      },
      live: "2",
      history: "Before this: 1",
    });
    await back("123", stage);
    expect(alias.FunctionVersion).toBe("3");
    expect(versions[3]).toEqual(version(before));
    expect(visit(functionAddress).status).toBe(403);
    expect(visit(site).status).toBe(200);
    // Healthy with the secret, then once without
    expect(asked).toEqual([...Array(3).fill(ORIGIN_SECRET), undefined]);
  });

  it("gives visitors nothing that answers without the secret", async () => {
    const { alias, visit } = fakeStage({
      ...closed,
      versions: { 1: version(open, { cloudFront: false }), 2: version(now) },
      live: "2",
      history: "Before this: 1",
    });
    await expect(back("123", stage)).rejects.toThrow(
      "visitors still get version 2. Without CloudFront's secret it has to answer 403",
    );
    expect(alias).toEqual({
      FunctionVersion: "2",
      Description: "Before this: 1",
    });
    expect(visit(functionAddress).status).toBe(403);
  });
});

it("goes back without CloudFront as before, and asks for no refusal", async () => {
  const { alias, asked, versions } = fakeStage({
    cloudFront: false,
    versions: {
      1: version(before, { cloudFront: false }),
      2: version(now, { cloudFront: false }),
    },
    live: "2",
    history: "Before this: 1",
  });
  await back("123", stage);
  expect(alias.FunctionVersion).toBe("1");
  expect(Object.keys(versions)).toHaveLength(2);
  expect(asked).toEqual([undefined, undefined, undefined]);
});

// Before the migrations, which nothing undoes. Anything after it would be a call that isn't expected
it("stops a release at once when CloudFront's secret is missing", async () => {
  fakeStage({
    cloudFront: true,
    versions: { 1: version(now) },
    live: "1",
    history: "Before this: nothing",
  });
  await expect(release("123", stage, before)).rejects.toThrow(
    "no ORIGIN_SECRET",
  );
});

describe("showRunning", () => {
  const given = (history: string) =>
    fakeStage({ ...closed, versions: { 1: version(now) }, live: "1", history });

  it("gives the image that visitors get", async () => {
    given("Before this: nothing");
    expect(await showRunning(stage)).toBe(now);
  });

  it("stops when nothing was released yet", async () => {
    given("");
    await expect(showRunning(stage)).rejects.toThrow("runs nothing yet");
  });
});
