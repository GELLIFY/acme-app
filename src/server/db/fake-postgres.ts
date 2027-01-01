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
const signedIn = Buffer.concat([
  message("R", Buffer.alloc(4)),
  message("Z", Buffer.from("I")),
]);
const sslRequest = 80877103;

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
 * A server that lets everybody sign in, with or without TLS, and then never answers. It doesn't
 * close a connection either: that is up to the client.
 */
export async function startFakePostgres() {
  const tls = selfSigned();
  /** The passwords it received, in order. */
  const passwords: string[] = [];
  /** One for each connection, done when the client closes it. */
  const closed: Promise<void>[] = [];

  const signIn = (socket: Socket) => {
    socket.write(askPassword);
    socket.once("data", (answer) => {
      passwords.push(answer.subarray(5, -1).toString());
      socket.write(signedIn);
    });
  };
  const server = createServer((socket) => {
    closed.push(
      new Promise((resolve) => socket.once("close", () => resolve())),
    );
    socket.on("error", () => {});
    socket.once("data", (first) => {
      if (first.readInt32BE(4) !== sslRequest) return signIn(socket);
      socket.write("S");
      const secure = new TLSSocket(socket, { isServer: true, ...tls });
      secure.on("error", () => {});
      secure.once("data", () => signIn(secure));
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );

  return {
    port: (server.address() as AddressInfo).port,
    passwords,
    closed,
    stop: () => server.close(),
  };
}
