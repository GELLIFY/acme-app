import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nightly, tagsFor } from "./aws/stage-names";

// The command line itself, as a person without an answer runs it. AWS is a server on this machine, and
// `gh` a script, so that a wrong command can't reach the real ones

const account = "123456789012"; // the one of AWS's examples
const owner = "acme/app";
let folder: string;
let server: Server;
let asked: string[] = [];

const xml = (action: string, inside: string) =>
  `<${action}Response><${action}Result>${inside}</${action}Result></${action}Response>`;
const stack = (name: string, tags: { Key: string; Value: string }[]) =>
  `<member><StackName>${name}</StackName><StackStatus>CREATE_COMPLETE</StackStatus><CreationTime>2027-01-01T00:00:00Z</CreationTime><Tags>${tags
    .map(
      ({ Key, Value }) =>
        `<member><Key>${Key}</Key><Value>${Value}</Value></member>`,
    )
    .join("")}</Tags></member>`;

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "aws-cli-"));
  const gh = join(folder, "gh");
  writeFileSync(
    gh,
    `#!/bin/sh
echo "$*" >> "${folder}/gh.log"
case "$*" in
  "repo view"*) echo ${owner} ;;
  "run list"*) echo "[]" ;;
esac
`,
  );
  chmodSync(gh, 0o755);
  // Not Bun's, because the setup of the tests replaces `Response`
  server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const form = new URLSearchParams(body);
    // The registry's calls say it in a header
    const target = String(request.headers["x-amz-target"]).split(".")[1];
    const action = form.get("Action") ?? target ?? "unknown";
    asked.push(action);
    const name = form.get("StackName") ?? "";
    const tags = name.endsWith("-images")
      ? tagsFor(undefined, { STAGE_TAGS: `repository=${owner}` })
      : tagsFor(nightly, {});
    const answers: Record<string, string> = {
      GetCallerIdentity: xml(
        "GetCallerIdentity",
        `<Account>${account}</Account>`,
      ),
      DescribeStacks: xml(
        "DescribeStacks",
        `<Stacks>${name && stack(name, tags)}</Stacks>`,
      ),
      DescribeImages: "{}",
    };
    // Everything else would be a change
    response.statusCode = answers[action] ? 200 : 400;
    response.end(answers[action] ?? "{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});
afterAll(() => {
  server.close();
  rmSync(folder, { recursive: true });
});

async function run(...args: string[]) {
  asked = [];
  rmSync(join(folder, "gh.log"), { force: true });
  const child = Bun.spawn(
    [process.execPath, "--no-env-file", "scripts/aws.ts", ...args],
    {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      // Nothing of this machine, its sign-ins least of all
      env: {
        PATH: `${folder}:${process.env.PATH}`,
        HOME: folder,
        AWS_ENDPOINT_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        AWS_ACCESS_KEY_ID: "fake",
        AWS_SECRET_ACCESS_KEY: "fake",
        AWS_MAX_ATTEMPTS: "1",
        AWS_ACCOUNT_ID: account,
        GITHUB_REPOSITORY: owner,
      },
    },
  );
  const said = await Bun.readableStreamToText(child.stdout);
  const errors = await Bun.readableStreamToText(child.stderr);
  const log = join(folder, "gh.log");
  return {
    said: said + errors,
    code: await child.exited,
    toGitHub: existsSync(log) ? readFileSync(log, "utf8") : "",
  };
}

const reads = ["GetCallerIdentity", "DescribeStacks", "DescribeImages"];
const changes = () => asked.filter((action) => !reads.includes(action));

describe("pnpm aws, when nobody answers", () => {
  it("remove-registry asks, and deletes nothing", async () => {
    const { said, code } = await run("remove-registry");
    expect(said).toContain("Delete all of it?");
    expect(said).toContain("Nothing changed.");
    expect(changes()).toEqual([]);
    expect(code).toBe(0);
  });

  it("nightly --off asks about deleting the role, and never creates it", async () => {
    const { said, code, toGitHub } = await run("nightly", "--off");
    expect(said).toContain("This deletes the role");
    expect(said).toContain("Nothing changed.");
    expect(changes()).toEqual([]);
    expect(toGitHub).not.toContain("-X");
    expect(code).toBe(0);
  });
});
