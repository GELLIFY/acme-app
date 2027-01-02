import { sleep } from "./shared";

/** What came back from `/api/health`, or why nothing did. */
export type Answer = { status: number; body: string } | { problem: string };

/** The body too: the pages answer 200 on any address, and a broken stream can have the status. */
export const isHealthy = (answer: Answer) =>
  "status" in answer &&
  answer.status === 200 &&
  answer.body === '{"status":"ok"}';

const describe = (answer: Answer) =>
  "problem" in answer
    ? answer.problem
    : `${answer.status} ${answer.body.slice(0, 200)}`;

/**
 * Asks until the answer is healthy a few times in a row, because one good answer can come from an
 * instance that is about to fail. The time has to cover a database that wakes up, which can take
 * more than 30 seconds.
 */
export async function waitUntilHealthy(
  ask: () => Promise<Answer>,
  { seconds = 120, inARow = 3, pause = 500 } = {},
) {
  const giveUp = Date.now() + seconds * 1000;
  let good = 0;
  for (;;) {
    const answer = await ask();
    good = isHealthy(answer) ? good + 1 : 0;
    if (good === inARow) return;
    if (Date.now() > giveUp) {
      throw new Error(
        `/api/health is not healthy after ${seconds} seconds. Last answer: ${describe(answer)}`,
      );
    }
    await sleep(pause);
  }
}

/**
 * What a version has to do before visitors get it. Behind CloudFront it also has to refuse who comes
 * without the secret: an image that doesn't know ORIGIN_SECRET works, and would answer to everyone.
 */
export async function checkVersion(
  ask: (originSecret?: string) => Promise<Answer>,
  { cloudFront, originSecret }: { cloudFront: boolean; originSecret?: string },
  options?: Parameters<typeof waitUntilHealthy>[1],
) {
  await waitUntilHealthy(() => ask(originSecret), options);
  if (!cloudFront) return;
  // Once, because it has just been healthy. Any other answer could mean that it is open
  const answer = await ask();
  if (!("status" in answer) || answer.status !== 403) {
    throw new Error(
      `Without CloudFront's secret it has to answer 403, or everyone could go around CloudFront. It answered: ${describe(answer)}`,
    );
  }
}

/** Asks the public address, like a visitor. */
export async function askAddress(address: string): Promise<Answer> {
  try {
    const response = await fetch(`${address}/api/health`, {
      signal: AbortSignal.timeout(70_000),
    });
    return { status: response.status, body: await response.text() };
  } catch (error) {
    return { problem: String(error) };
  }
}

/**
 * The request of a visitor to `/api/health`, as a function address hands it to the function. With the
 * secret it comes from CloudFront, for a version that refuses everything else.
 */
export const healthEvent = (originSecret?: string) => ({
  version: "2.0",
  routeKey: "$default",
  rawPath: "/api/health",
  rawQueryString: "",
  headers: {
    host: "release-check",
    "x-forwarded-for": "127.0.0.1",
    ...(originSecret && { "x-origin-secret": originSecret }),
  },
  requestContext: {
    accountId: "anonymous",
    apiId: "release-check",
    domainName: "release-check",
    domainPrefix: "release-check",
    http: {
      method: "GET",
      path: "/api/health",
      protocol: "HTTP/1.1",
      sourceIp: "127.0.0.1",
      userAgent: "release-check",
    },
    requestId: "release-check",
    routeKey: "$default",
    stage: "$default",
    time: "01/Jan/2027:00:00:00 +0000",
    timeEpoch: 0,
  },
  isBase64Encoded: false,
});

/** Reads a streamed answer: the status and headers as JSON, eight zero bytes, then the body. */
export function readStreamed(payload: string): Answer {
  const separator = "\0".repeat(8);
  const at = payload.indexOf(separator);
  if (at < 0) return { problem: payload.slice(0, 300) || "an empty answer" };
  const { statusCode } = JSON.parse(payload.slice(0, at)) as {
    statusCode: number;
  };
  return { status: statusCode, body: payload.slice(at + separator.length) };
}
