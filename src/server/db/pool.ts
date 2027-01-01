import { Signer, type SignerConfig } from "@aws-sdk/rds-signer";
import { Pool } from "pg";

type TokenSigner = Pick<Signer, "getAuthToken">;

type PoolOptions = {
  /** How long to wait for a connection. Without it, as long as the system allows. */
  connectionTimeoutMillis?: number;
  /** The tests replace it, because the real one needs AWS credentials. */
  createSigner?: (config: SignerConfig) => TokenSigner;
};

/**
 * Connections to Postgres, for the app and for the migrations. With "aws-iam" the password is a
 * token that lasts 15 minutes, made from the AWS credentials and the region of the process.
 */
export function createPool(
  url: string,
  auth?: "aws-iam",
  {
    connectionTimeoutMillis,
    createSigner = (config) => new Signer(config),
  }: PoolOptions = {},
) {
  if (auth !== "aws-iam") {
    return new Pool({ connectionString: url, connectionTimeoutMillis });
  }

  // In parts and not as `connectionString`, because pg would take the password from there
  const parts = URL.parse(url);
  // `new URL` would throw an error that contains the whole address, and Node would log it
  if (!parts) throw new Error("DATABASE_URL is not a valid URL");
  const { hostname, port, username, pathname, searchParams } = parts;
  const server = {
    host: hostname,
    port: Number(port || 5432),
    user: decodeURIComponent(username),
  };
  const signer = createSigner({
    hostname: server.host,
    port: server.port,
    username: server.user,
  });

  const pool = new Pool({
    ...server,
    database: decodeURIComponent(pathname.slice(1)),
    // pg calls it for each new connection
    password: () => signer.getAuthToken(),
    ssl: { rejectUnauthorized: searchParams.get("sslmode") !== "no-verify" },
    connectionTimeoutMillis,
  });

  // A platform that freezes the process between requests can find a connection closed when it
  // wakes up. Without a listener that would stop the process; the pool replaces the connection.
  pool.on("error", () => {});

  return pool;
}
