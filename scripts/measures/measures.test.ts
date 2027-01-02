import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeGh, kindOf, pullRequest, recorded } from "./answers";
import { type Gh, readFacts } from "./github";
import { choosePeriod, dayOf, lastDay } from "./period";
import { duration, type Report, toMarkdown } from "./report";
import { toMetrics } from "./send";

const period = choosePeriod(
  new Date("2027-01-02T09:00:00Z"),
  "2026-12-31",
  "2027-01-02",
);

describe("the period", () => {
  const days = (from?: string, to?: string) => {
    const chosen = choosePeriod(new Date("2027-01-04T05:30:00Z"), from, to);
    return [dayOf(chosen.from), lastDay(chosen)];
  };

  it("is the last seven full days, or the days that were asked for", () => {
    expect(days()).toEqual(["2026-12-28", "2027-01-03"]);
    expect(days("2026-12-01")).toEqual(["2026-12-01", "2027-01-03"]);
    expect(days(undefined, "2026-12-20")).toEqual(["2026-12-14", "2026-12-20"]);
    expect(days("2027-01-04", "2027-01-04")).toEqual([
      "2027-01-04",
      "2027-01-04",
    ]);
  });

  it.each([
    ["2027-02-31", undefined],
    ["yesterday", undefined],
    ["2026-12-03", "2026-12-01"],
    [undefined, "2027-01-05"],
  ])("refuses %p to %p", (from, to) => {
    expect(() => days(from, to)).toThrow();
  });
});

describe("reading GitHub", () => {
  it("asks for the rest of a long list", () => {
    const answers = recorded();
    const pr = pullRequest(answers, 260);
    pr.comments.pageInfo = { hasNextPage: true, endCursor: "C1" };
    const second = {
      data: {
        repository: {
          pullRequest: {
            comments: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ body: "## Review, round 3 of 3" }],
            },
          },
        },
      },
    };
    const gh = fakeGh(answers);
    const facts = readFacts(
      (args) =>
        args.includes("after=C1") && args.includes("number=260")
          ? JSON.stringify(second)
          : gh(args),
      period,
    );
    const comments = facts.pullRequests.find(
      ({ number }) => number === 260,
    )?.comments;
    expect(comments).toHaveLength(3);
    expect(comments?.at(-1)).toBe("## Review, round 3 of 3");
  });

  it("stops at the pull requests from before the period", () => {
    const answers = recorded();
    const { pullRequests } = answers.pullRequests.data.repository;
    pullRequests.pageInfo = { hasNextPage: true, endCursor: "P1" };
    let pages = 0;
    const gh = fakeGh(answers);
    const counting: Gh = (args) => {
      if (kindOf(args) === "pullRequests") {
        pages++;
        // The second page ends with an old one, and says that there is a third
        const last = pullRequests.nodes.at(-1);
        if (pages === 2 && last) last.updatedAt = "2026-12-30T23:59:59Z";
      }
      return gh(args);
    };
    readFacts(counting, period);
    expect(pages).toBe(2);
  });

  it("never asks who did something", () => {
    const calls: string[] = [];
    const gh = fakeGh(recorded());
    readFacts((args) => {
      calls.push(args.join(" "));
      return gh(args);
    }, period);
    expect(calls.join("\n")).not.toMatch(/author\b|actor|login|email|user/i);
  });

  it("takes only a commit that GitHub doesn't know for one that isn't on main", () => {
    const answer = (stderr: string) => {
      const gh = fakeGh(recorded());
      const facts = readFacts((args) => {
        if (kindOf(args) !== "compare") return gh(args);
        throw Object.assign(new Error("gh failed"), { stderr });
      }, period);
      return () => facts.isOnMain("abc1234");
    };
    expect(answer("gh: Not Found (HTTP 404)")()).toBe(false);
    expect(answer("gh: Server Error (HTTP 502)")).toThrow(
      "asking for if abc1234 is on main: gh: Server Error (HTTP 502)",
    );
  });

  it("fails when GitHub doesn't list every run", () => {
    const gh = fakeGh(recorded());
    // It lists 1,000 at most. The page after them is empty, and says that there are none at all
    const capped: Gh = (args) => {
      if (kindOf(args) !== "runs") return gh(args);
      const page = Number(/&page=(\d+)/.exec(args.join(" "))?.[1]);
      const runs = Array.from({ length: 100 }, (_, index) => ({
        id: page * 100 + index,
        conclusion: "success",
      }));
      return JSON.stringify(
        page > 10
          ? { total_count: 0, workflow_runs: [] }
          : { total_count: 1489, workflow_runs: runs },
      );
    };
    expect(() => readFacts(capped, period)).toThrow(
      "GitHub listed 1000 of 1489 runs of CI on main. Choose a shorter period.",
    );
  });
});

const report: Report = {
  repository: "sample-app",
  from: "2026-12-28",
  to: "2027-01-03",
  measures: [
    {
      name: "delivery.rounds",
      label: "Rounds of review",
      of: "2 pull requests with a verdict",
      unit: "rounds",
      cases: 2,
      values: { median: 2, most: 3, reached_three: 1 },
      each: { "#1": 1, "#2": 3 },
    },
    {
      name: "delivery.time_to_merge",
      label: "Time",
      of: "1 merge",
      unit: "seconds",
      cases: 1,
      values: { median: 90, slowest: 90 },
      each: { "#1": 90 },
    },
    {
      name: "delivery.time_to_staging",
      label: "Staging",
      of: "0 merges",
      unit: "seconds",
      cases: 0,
      reason: "this project has no staging",
    },
  ],
};

describe("the result", () => {
  it("is a table that says what isn't known", () => {
    const text = toMarkdown(report);
    expect(text).toContain("median 2, most 3, 1 reached three (#1: 1, #2: 3)");
    expect(text).toContain("median 1 min 30 s, slowest 1 min 30 s (#1)");
    expect(text).toMatch(/Staging +\| not known: this project has no staging/);
  });

  it.each([
    [0, "0 s"],
    [59.6, "1 min"],
    [3601, "1 h"],
    [7504, "2 h 5 min"],
    [90000, "1 d 1 h"],
  ])("writes %p seconds as %p", (seconds, text) => {
    expect(duration(seconds)).toBe(text);
  });

  it("goes to the telemetry backend without what isn't known", () => {
    expect(
      toMetrics(report).map(({ name, unit, value }) => [name, unit, value]),
    ).toEqual([
      ["delivery.rounds.median", "1", 2],
      ["delivery.rounds.most", "1", 3],
      ["delivery.rounds.reached_three", "1", 1],
      ["delivery.rounds.cases", "1", 2],
      ["delivery.time_to_merge.median", "s", 90],
      ["delivery.time_to_merge.slowest", "s", 90],
      ["delivery.time_to_merge.cases", "1", 1],
    ]);
  });
});

describe("the command", () => {
  let folder = "";
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "measures-"));
    writeFileSync(join(folder, "report.json"), JSON.stringify(report));
  });
  afterAll(() => rmSync(folder, { recursive: true }));

  // Not spawnSync: the collector below answers from this process
  async function run(args: string[], env: Record<string, string> = {}) {
    const child = spawn(
      process.execPath,
      ["--no-env-file", "scripts/measures.ts", ...args],
      { env: { PATH: `${folder}:${process.env.PATH}`, ...env } },
    );
    let output = "";
    child.stdout.on("data", (text) => (output += text));
    child.stderr.on("data", (text) => (output += text));
    const status = await new Promise((done) => child.on("close", done));
    return { status, output };
  }

  it("fails and names the call when gh fails", async () => {
    const gh = join(folder, "gh");
    writeFileSync(gh, "#!/bin/sh\necho 'gh: Bad credentials' >&2\nexit 1\n");
    chmodSync(gh, 0o755);
    const summary = join(folder, "summary.md");
    writeFileSync(summary, "");
    const { status, output } = await run([], {
      GITHUB_ACTIONS: "true",
      GITHUB_STEP_SUMMARY: summary,
    });
    expect(status).toBe(1);
    expect(output).toBe(
      "::error::gh api graphql failed, asking for the repository: gh: Bad credentials\n",
    );
    expect(readFileSync(summary, "utf8")).toBe("");
  });

  it("sends nothing without an address, and says so in one line", async () => {
    const unset: Record<string, string>[] = [
      {},
      // What GitHub gives for a variable that the repository doesn't have
      { OTEL_EXPORTER_OTLP_ENDPOINT: "" },
    ];
    for (const env of unset) {
      const { status, output } = await run(
        ["--send", join(folder, "report.json")],
        env,
      );
      expect(status).toBe(0);
      expect(output).toMatch(/^Nothing was sent: .*\n$/);
    }
  });

  it("sends the numbers and the key, and fails when they aren't taken", async () => {
    let status = 200;
    let answer = Buffer.alloc(0);
    const calls: { path?: string; key: unknown; body: string }[] = [];
    // Not Bun.serve: the tests replace the global Response with a browser's
    const collector = createServer((request, response) => {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", () => {
        calls.push({
          path: request.url,
          key: request.headers["x-key"],
          body: Buffer.concat(parts).toString(),
        });
        response.writeHead(status).end(answer);
      });
    });
    await new Promise<void>((done) => collector.listen(0, done));
    const { port } = collector.address() as AddressInfo;
    const env = {
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://localhost:${port}`,
      OTEL_EXPORTER_OTLP_HEADERS: "x-key=secret",
      // The app's, which must not change where these numbers go
      OTEL_SERVICE_NAME: "the-app",
      OTEL_SDK_DISABLED: "true",
    };
    try {
      const sent = await run(["--send", join(folder, "report.json")], env);
      expect(sent).toEqual({
        status: 0,
        output: "Sent to the telemetry backend: 7 numbers\n",
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ path: "/v1/metrics", key: "secret" });
      // Protobuf, where texts are readable
      expect(calls[0]?.body).toContain("delivery.rounds.reached_three");
      expect(calls[0]?.body).toContain("sample-app-delivery");
      expect(calls[0]?.body).not.toContain("the-app");
      // Nor the machine, or who is signed in there
      expect(calls[0]?.body).not.toMatch(/host\.|process\.|os\./);
      expect(calls[0]?.body).not.toContain("time_to_staging");

      // 200, and in protobuf: partial_success { rejected_data_points: 5 }
      answer = Buffer.from([0x0a, 0x02, 0x08, 0x05]);
      const dropped = await run(["--send", join(folder, "report.json")], env);
      expect(dropped.status).toBe(1);
      expect(dropped.output).toContain("rejectedDataPoints");

      answer = Buffer.alloc(0);
      status = 401;
      const refused = await run(["--send", join(folder, "report.json")], env);
      expect(refused.status).toBe(1);
      expect(refused.output).toContain(
        "The telemetry backend didn't take them",
      );
    } finally {
      collector.close();
    }
  });
});
