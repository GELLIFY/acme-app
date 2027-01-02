import { randomBytes } from "node:crypto";
import { askAddress, isHealthy } from "./health";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Someone who signs up on the trial's stage. The stage and the account are gone an hour later. */
export type Visitor = { name: string; email: string; password: string };
export const newVisitor = (): Visitor => {
  const id = randomBytes(8).toString("hex");
  return {
    name: "Trial",
    // Reserved for examples, so no mail can reach anyone
    email: `trial-${id}@example.com`,
    password: randomBytes(16).toString("hex"),
  };
};

const timeout = () => AbortSignal.timeout(70_000);

/** Stops at an answer with another status, with the start of what it says. */
async function expectStatus(what: string, answer: Response, wanted: number) {
  const body = await answer.text();
  if (answer.status !== wanted) {
    throw new Error(
      `${what} has to answer ${wanted}. It answered ${answer.status} ${body.slice(0, 200)}`,
    );
  }
  return body;
}

/** The site and its health, at the address of CloudFront. */
export async function checkSite(
  address: string,
  { ask = fetch as Fetch, health = askAddress } = {},
) {
  const page = await expectStatus(
    "The site",
    await ask(`${address}/`, { signal: timeout() }),
    200,
  );
  if (!/<html/i.test(page)) throw new Error("The site has no page");
  const answer = await health(address);
  if (!isHealthy(answer)) {
    throw new Error(`/api/health isn't healthy: ${JSON.stringify(answer)}`);
  }
}

/** The function's own address, which goes around CloudFront. */
export async function checkClosed(address: string, ask = fetch as Fetch) {
  for (const path of ["/", "/api/health"]) {
    const answer = await ask(address + path, { signal: timeout() });
    await expectStatus(`The function's own address, ${path},`, answer, 403);
  }
}

/** Calls Better Auth like the app in a browser does. */
async function post(ask: Fetch, address: string, path: string, body: object) {
  const answer = await ask(`${address}/api/auth/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: address },
    body: JSON.stringify(body),
    signal: timeout(),
  });
  await expectStatus(path, answer, 200);
  return answer.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

export const signUp = (
  address: string,
  visitor: Visitor,
  ask = fetch as Fetch,
) => post(ask, address, "sign-up/email", visitor);

/** Signs in, and asks the app who it is with the cookie it gave. */
export async function checkSignIn(
  address: string,
  { email, password }: Visitor,
  ask = fetch as Fetch,
) {
  const cookie = await post(ask, address, "sign-in/email", { email, password });
  const answer = await ask(`${address}/api/auth/get-session`, {
    headers: { cookie },
    signal: timeout(),
  });
  const body = await expectStatus("get-session", answer, 200);
  const session = JSON.parse(body) as { user?: { email?: string } } | null;
  if (session?.user?.email !== email) {
    throw new Error("The sign-in worked, but the app doesn't know who it is");
  }
}
