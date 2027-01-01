import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLSSocket } from "node:tls";

// Only for the tests: the in-memory database they use has no connections to sign in to

/** A message of the Postgres protocol: its type, its length and its content. */
const message = (type: string, content: Buffer) => {
  const length = Buffer.alloc(4);
  length.writeInt32BE(content.length + 4);
  return Buffer.concat([Buffer.from(type), length, content]);
};
const askPassword = message("R", Buffer.from([0, 0, 0, 3]));
const ready = message("Z", Buffer.from("I"));
const signedIn = Buffer.concat([message("R", Buffer.alloc(4)), ready]);
const sslRequest = 80877103;
/** The answer to `select … as locked`: one row, false. */
const notLocked = Buffer.concat([
  message(
    "T",
    Buffer.concat([
      Buffer.from([0, 1]),
      Buffer.from("locked\0"),
      // No table and no column, then a boolean of 1 byte, without a modifier, as text
      Buffer.from([
        0, 0, 0, 0, 0, 0, 0, 0, 0, 16, 0, 1, 255, 255, 255, 255, 0, 0,
      ]),
    ]),
  ),
  message("D", Buffer.from([0, 1, 0, 0, 0, 1, ...Buffer.from("f")])),
  message("C", Buffer.from("SELECT 1\0")),
  ready,
]);

function selfSigned() {
  const folder = mkdtempSync(join(tmpdir(), "fake-postgres-"));
  try {
    const key = join(folder, "key.pem");
    const cert = join(folder, "cert.pem");
    const { status, stderr } = spawnSync(
      "openssl",
      // prettier-ignore
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-keyout", key, "-out", cert],
      { encoding: "utf8" },
    );
    if (status !== 0) throw new Error(`openssl failed: ${stderr}`);
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/**
 * A server that lets everybody sign in, with or without TLS, and then answers only that somebody
 * else has the advisory lock, if `lockHeld`. It closes no connection until `drop`: that is up to
 * the client.
 */
export async function startFakePostgres({
  host = "127.0.0.1",
  lockHeld = false,
} = {}) {
  const tls = selfSigned();
  /** The passwords it received, in order. */
  const passwords: string[] = [];
  /** One for each connection, done when the client closes it. */
  const closed: Promise<void>[] = [];
  const open = new Set<Socket>();

  const signIn = (socket: Socket) => {
    socket.write(askPassword);
    socket.once("data", (answer) => {
      passwords.push(answer.subarray(5, -1).toString());
      socket.write(signedIn);
      socket.on("data", (query) => {
        if (lockHeld && query.includes("pg_try_advisory_lock")) {
          socket.write(notLocked);
        }
      });
    });
  };
  const server = createServer((socket) => {
    closed.push(
      new Promise((resolve) => socket.once("close", () => resolve())),
    );
    open.add(socket);
    socket.once("close", () => open.delete(socket));
    socket.on("error", () => {});
    socket.once("data", (first) => {
      if (first.readInt32BE(4) !== sslRequest) return signIn(socket);
      socket.write("S");
      const secure = new TLSSocket(socket, { isServer: true, ...tls });
      secure.on("error", () => {});
      secure.once("data", () => signIn(secure));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => resolve());
  });

  return {
    port: (server.address() as AddressInfo).port,
    passwords,
    closed,
    /** Closes every connection, like a server that restarts. */
    drop: () => {
      for (const socket of open) socket.destroy();
    },
    stop: () => server.close(),
  };
}
