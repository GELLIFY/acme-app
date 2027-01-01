import { afterAll, beforeAll, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import {
  type AddressInfo,
  createServer,
  type Server,
  type Socket,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLSSocket } from "node:tls";
import { createPool } from "./pool";

/** A message of the Postgres protocol: its type, its length and its content. */
const message = (type: string, content: Buffer) => {
  const length = Buffer.alloc(4);
  length.writeInt32BE(content.length + 4);
  return Buffer.concat([Buffer.from(type), length, content]);
};
const askPassword = message("R", Buffer.from([0, 0, 0, 3]));
const signedIn = Buffer.concat([
  message("R", Buffer.alloc(4)),
  message("Z", Buffer.from("I")),
]);

// Only what signing in needs. The in-memory database of the other tests has no connections
const passwords: string[] = [];
let server: Server;
let port: number;

beforeAll(async () => {
  const folder = mkdtempSync(join(tmpdir(), "pool-"));
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  const { status, stderr } = spawnSync(
    "openssl",
    // prettier-ignore
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-keyout", key, "-out", cert],
    { encoding: "utf8" },
  );
  if (status !== 0) throw new Error(`openssl failed: ${stderr}`);
  const tls = { key: readFileSync(key), cert: readFileSync(cert) };
  rmSync(folder, { recursive: true });

  server = createServer((socket: Socket) => {
    socket.on("error", () => {});
    socket.once("data", () => {
      socket.write("S");
      const secure = new TLSSocket(socket, { isServer: true, ...tls });
      secure.on("error", () => {});
      secure.once("data", () => {
        secure.write(askPassword);
        secure.once("data", (answer) => {
          passwords.push(answer.subarray(5, -1).toString());
          secure.write(signedIn);
        });
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => {
  server.close();
});

it("signs in each new connection with its own token, not with the password of the URL", async () => {
  const signed: object[] = [];
  let tokens = 0;
  const pool = createPool(
    `postgres://app%40team:from-url@localhost:${port}/main?sslmode=no-verify`,
    "aws-iam",
    {
      createSigner: (config) => {
        signed.push(config);
        return { getAuthToken: async () => `token-${++tokens}` };
      },
    },
  );

  const first = await pool.connect();
  const second = await pool.connect();
  first.release();
  // This one is open already, so it needs no token
  const again = await pool.connect();
  again.release();
  second.release();
  await pool.end();

  expect(signed).toEqual([
    { hostname: "localhost", port, username: "app@team" },
  ]);
  expect(passwords).toEqual(["token-1", "token-2"]);
});

it("refuses a certificate that it can't verify, and sends it no token", async () => {
  passwords.length = 0;
  const pool = createPool(`postgres://app@localhost:${port}/main`, "aws-iam", {
    createSigner: () => ({ getAuthToken: async () => "token" }),
  });

  await expect(pool.connect()).rejects.toThrow(/self.signed/i);
  await pool.end();
  expect(passwords).toEqual([]);
});

it("does not show a URL that it can't read", () => {
  let error: unknown;
  try {
    createPool("postgres://app:sec/ret@localhost:5432/main", "aws-iam");
  } catch (thrown) {
    error = thrown;
  }
  expect(Bun.inspect(error)).toContain("DATABASE_URL is not a valid URL");
  expect(
    JSON.stringify(error, Object.getOwnPropertyNames(error)),
  ).not.toContain("sec/ret");
});
