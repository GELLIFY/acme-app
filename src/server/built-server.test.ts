import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { join, resolve } from "node:path";

// The server of the image as it is built, on Node: when a response ends depends on both. Its own
// build, because the checks run the tests without one or next to one that isn't finished

const modules = resolve("node_modules");
let folder: string;
const page = `<!doctype html>${"<p>page</p>".repeat(50)}`;

beforeAll(async () => {
  mkdirSync(join(modules, ".cache"), { recursive: true });
  // In node_modules, because the server looks there for pino
  folder = mkdtempSync(join(modules, ".cache/built-server-"));
  mkdirSync(join(folder, "client"));
  writeFileSync(join(folder, "client/index.html"), page);
  const build = Bun.spawn(
    [
      "node",
      join(modules, "vite/bin/vite.js"),
      "build",
      "--ssr",
      "--outDir",
      join(folder, "server"),
      "--logLevel",
      "error",
    ],
    {
      env: { ...process.env, NODE_ENV: "production" },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const errors = await new Response(build.stderr).text();
  if ((await build.exited) !== 0) throw new Error(errors);
}, 60_000);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  // The server before its collector, or it would wait for it
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Starts the built server with only these variables, on a port of its own. */
async function start(env: Record<string, string> = {}) {
  const child = Bun.spawn(["node", join(folder, "server/index.js")], {
    // No .env here
    cwd: folder,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "production",
      PORT: "0",
      // Nothing listens on port 1
      DATABASE_URL: "postgres://app:secret@127.0.0.1:1/main",
      BETTER_AUTH_SECRET: "fake-secret-for-tests-only-0123456789",
      BETTER_AUTH_URL: "http://localhost:3000",
      RESEND_API_KEY: "re_fake",
      ...(!env.OTEL_EXPORTER_OTLP_ENDPOINT && { OTEL_SDK_DISABLED: "true" }),
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  let output = "";
  const { promise: port, resolve: ready } = Promise.withResolvers<number>();
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const part of stream) {
      output += decoder.decode(part, { stream: true });
      const [, found] = /Ready on port (\d+)/.exec(output) ?? [];
      if (found) ready(Number(found));
    }
  };
  const all = Promise.all([read(child.stdout), read(child.stderr)]);
  const stop = async () => {
    child.kill();
    await child.exited;
    await all;
    return output;
  };
  cleanups.push(stop);
  const ended = child.exited.then(async () => {
    await all;
    throw new Error(`The server ended: ${output}`);
  });
  ended.catch(() => {});
  return { port: await Promise.race([port, ended]), stop };
}

/**
 * Sends a request and notes when the last byte of the response arrived. Without `fetch`, which says
 * when it gives the body to its caller.
 */
function request(
  port: number,
  path: string,
  headers: Record<string, string> = {},
  method = "GET",
) {
  return new Promise<{ status: number; text: string; end: number }>(
    (done, fail) => {
      const socket = connect(port, "127.0.0.1", () => {
        const lines = Object.entries({
          host: "localhost:3000",
          connection: "close",
          ...headers,
        }).map(([name, value]) => `${name}: ${value}\r\n`);
        socket.write(`${method} ${path} HTTP/1.1\r\n${lines.join("")}\r\n`);
      });
      let text = "";
      let end = 0;
      socket.on("data", (part) => {
        text += part.toString("latin1");
        end = performance.now();
      });
      socket.on("error", fail);
      socket.on("close", () =>
        done({ status: Number(text.split(" ")[1]), text, end }),
      );
    },
  );
}

/** A wrong sign-in. Not over the socket above: closing it after a refused body can lose the answer. */
const signIn = (port: number, headers: Record<string, string>) =>
  new Promise<number | undefined>((done, fail) => {
    httpRequest({
      host: "127.0.0.1",
      port,
      path: "/api/auth/sign-in/email",
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        "content-type": "application/json",
        ...headers,
      },
    })
      .on("response", (response) => {
        response.resume();
        response.on("end", () => done(response.statusCode));
      })
      .on("error", fail)
      .end(JSON.stringify({ email: "a@example.com", password: "wrong-one" }));
  });

/**
 * What happened to wrong sign-ins, one after the other. The app allows three from one address, and
 * those fail with 500 here, because there is no database.
 */
async function signIns(port: number, headers: Record<string, string>[]) {
  const results: string[] = [];
  for (const one of headers) {
    const status = await signIn(port, one);
    if (status !== 429 && status !== 500) throw new Error(`Got ${status}`);
    results.push(status === 429 ? "limited" : "tried");
  }
  return results;
}
const limited = ["tried", "tried", "tried", "limited", "limited", "limited"];
const six = <T>(make: (n: number) => T) =>
  Array.from({ length: 6 }, (_, n) => make(n + 1));
const allTried = six(() => "tried");

describe("the visitor's address", () => {
  it("is the connection's, whatever address the caller sends", async () => {
    const { port } = await start();
    expect(
      await signIns(
        port,
        six((n) => ({ "x-forwarded-for": `6.6.6.${n}` })),
      ),
    ).toEqual(limited);
  });

  it("is what the header of the proxy says", async () => {
    const { port } = await start({ TRUST_PROXY: "x-viewer-ip" });
    expect(
      await signIns(
        port,
        six((n) => ({
          "x-viewer-ip": "1.2.3.4",
          "x-forwarded-for": `6.6.6.${n}`,
        })),
      ),
    ).toEqual(limited);
    expect(
      await signIns(
        port,
        six((n) => ({
          "x-viewer-ip": `1.2.4.${n}`,
          "x-forwarded-for": "6.6.6.6",
        })),
      ),
    ).toEqual(allTried);
  });

  it("is what the last of the trusted proxies added", async () => {
    const { port } = await start({ TRUST_PROXY: "1" });
    expect(
      await signIns(
        port,
        six((n) => ({ "x-forwarded-for": `6.6.6.${n}, 1.2.3.4` })),
      ),
    ).toEqual(limited);
    expect(
      await signIns(
        port,
        six((n) => ({ "x-forwarded-for": `6.6.6.6, 1.2.4.${n}` })),
      ),
    ).toEqual(allTried);
  });

  it.each(["a, b", "false", "none"])(
    "stops the server at TRUST_PROXY=%p, which is no header",
    async (TRUST_PROXY) => {
      await expect(start({ TRUST_PROXY })).rejects.toThrow(
        `TRUST_PROXY is "${TRUST_PROXY}"`,
      );
    },
  );
});

/** A collector that notes when each request arrived, and answers after `delay`, or never. */
async function startCollector(delay: number | "never") {
  const received: { at: number; url: string; body: Buffer }[] = [];
  const server: Server = createServer((incoming, response) => {
    const parts: Buffer[] = [];
    incoming.on("data", (part: Buffer) => parts.push(part));
    incoming.on("end", () => {
      received.push({
        at: performance.now(),
        url: incoming.url ?? "",
        body: Buffer.concat(parts),
      });
      if (delay !== "never") setTimeout(() => response.end(), delay);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return {
    received,
    url: `http://127.0.0.1:${port}`,
    /** When the spans, or the logs, of a trace arrived. */
    traceAt: (trace: string, signal = "traces") =>
      received.find(
        ({ url, body }) =>
          url === `/v1/${signal}` && body.includes(Buffer.from(trace, "hex")),
      )?.at,
  };
}
/** A trace of its own for a request, to find it in what the collector got. */
function newTrace() {
  const id = randomBytes(16).toString("hex");
  return {
    id,
    headers: { traceparent: `00-${id}-${randomBytes(8).toString("hex")}-01` },
  };
}

describe("the origin secret", () => {
  const secret = "origin-secret-only-for-this-test";

  it("is needed for every request, and stays out of logs and telemetry", async () => {
    const collector = await startCollector(0);
    const { port, stop } = await start({
      ORIGIN_SECRET: secret,
      OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
      // Logs every request
      OTEL_TRACES_SAMPLER_ARG: "1",
    });
    const ask = async (path: string, headers?: Record<string, string>) =>
      (await request(port, path, headers)).status;

    for (const path of ["/", "/api/health", "/api/rest/todos"]) {
      expect(await ask(path)).toBe(403);
      expect(await ask(path, { "x-origin-secret": "" })).toBe(403);
      expect(await ask(path, { "x-origin-secret": "short" })).toBe(403);
      const sameLength = secret.replace("only", "ONLY");
      expect(await ask(path, { "x-origin-secret": sameLength })).toBe(403);
    }
    const { id, headers } = newTrace();
    const right = { "x-origin-secret": secret, ...headers };
    expect(await ask("/", right)).toBe(200);
    // Passes the secret, and then needs a user
    expect(await ask("/api/rest/todos", right)).toBe(401);

    // Sends the rest of its telemetry
    const output = await stop();
    expect(output).toContain("wide_event");
    expect(output).toContain(id);
    expect(output).not.toContain(secret);
    expect(collector.traceAt(id)).toBeDefined();
    const signals = new Set(collector.received.map(({ url }) => url));
    expect([...signals].sort()).toEqual([
      "/v1/logs",
      "/v1/metrics",
      "/v1/traces",
    ]);
    for (const { body } of collector.received) {
      expect(body.includes(secret)).toBe(false);
    }
  });

  it("stops the server when no request could match it", async () => {
    const error = await start({ ORIGIN_SECRET: `${secret}\n` }).catch(String);
    expect(error).toContain("ORIGIN_SECRET can't be sent in a header");
    expect(error).not.toContain(secret);
  });

  // The Lambda Web Adapter asks for `/` without the secret, and takes 100 to 499 as ready:
  // https://github.com/awslabs/aws-lambda-web-adapter/blob/v1.1.0/README.md
  it("answers the readiness check of the image on Lambda with a status it accepts", async () => {
    const { port } = await start({ ORIGIN_SECRET: secret });
    const { status } = await request(port, "/");
    expect(status).toBe(403);
    expect(status).toBeLessThan(500);
  });
});

describe("telemetry before the end of the response", () => {
  const responses: [string, string, Record<string, string>, RegExp][] = [
    ["a plain response", "/api/none", {}, /404 Not Found/],
    // More than 1 KB, so it is compressed while it is sent
    [
      "a streamed response",
      "/api/rest/openapi",
      { "accept-encoding": "gzip" },
      /transfer-encoding: chunked/i,
    ],
    ["a file with a content-length", "/", {}, /content-length: 565\r\n/i],
  ];

  it.each(responses)(
    "has arrived before the client has the end of %s",
    async (_, path, more, expected) => {
      // The answer is late, to show that the response waits for it
      const collector = await startCollector(150);
      const { port } = await start({
        OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
        TELEMETRY_FLUSH_MS: "1000",
      });
      const { id, headers } = newTrace();
      const { text, end } = await request(port, path, { ...headers, ...more });

      expect(text).toMatch(expected);
      const at = collector.traceAt(id);
      expect(at).toBeDefined();
      expect(end - (at ?? end)).toBeGreaterThan(100);
    },
  );

  // Their headers are all the client waits for
  it.each(["/", "/api/none"])(
    "has arrived before the client has the answer to HEAD %s",
    async (path) => {
      const collector = await startCollector(150);
      const { port } = await start({
        OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
        TELEMETRY_FLUSH_MS: "1000",
      });
      const { id, headers } = newTrace();
      const { text, end } = await request(port, path, headers, "HEAD");

      expect(text).toEndWith("\r\n\r\n");
      const at = collector.traceAt(id);
      expect(at).toBeDefined();
      expect(end - (at ?? end)).toBeGreaterThan(100);
    },
  );

  it("has arrived for each of several requests at once", async () => {
    const collector = await startCollector(50);
    const { port } = await start({
      OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
      TELEMETRY_FLUSH_MS: "1000",
      // Logs every request
      OTEL_TRACES_SAMPLER_ARG: "1",
    });
    await Promise.all(
      Array.from({ length: 20 }, async (_, n) => {
        // Also while others are already being sent
        await Bun.sleep(n * 5);
        const { id, headers } = newTrace();
        const { end } = await request(port, "/api/rest/todos", headers);
        for (const signal of ["traces", "logs"]) {
          const at = collector.traceAt(id, signal);
          expect(at).toBeDefined();
          expect(end).toBeGreaterThan(at ?? end);
        }
      }),
    );
  });

  it.each(responses)(
    "holds %s only up to the limit when nobody answers",
    async (_, path, more, expected) => {
      const collector = await startCollector("never");
      const { port } = await start({
        OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
        TELEMETRY_FLUSH_MS: "300",
      });
      const began = performance.now();
      const { text, end } = await request(port, path, more);

      expect(text).toMatch(expected);
      expect(end - began).toBeGreaterThan(290);
      // Well before the second that flushTelemetry itself would wait
      expect(end - began).toBeLessThan(800);
    },
  );

  it("doesn't hold anything when it is off", async () => {
    const collector = await startCollector("never");
    const { port } = await start({
      OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
    });
    for (const [, path, more, expected] of responses) {
      const { text } = await request(port, path, more);
      expect(text).toMatch(expected);
    }
    // All three have ended and nothing was sent yet
    expect(collector.received).toEqual([]);
  });
});
