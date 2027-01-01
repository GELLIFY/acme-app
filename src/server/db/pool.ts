import { Signer, type SignerConfig } from "@aws-sdk/rds-signer";
import { Client, type ClientConfig, Pool } from "pg";

type TokenSigner = Pick<Signer, "getAuthToken">;

type PoolOptions = {
  /**
   * Gets the error of a connection that broke while nobody used it. Not the logger of the app,
   * because that one needs all its variables and the migrations have only two.
   */
  onLostConnection: (error: { code?: string; message: string }) => void;
  /** How long to wait for a connection. Without it, as long as the system allows. */
  connectionTimeoutMillis?: number;
  /** The tests replace it, because the real one needs AWS credentials. */
  createSigner?: (config: SignerConfig) => TokenSigner;
};

/**
 * Closes its connection when it can't make the token. pg only reports that error: the connection
 * would stay open, outside the limit of the pool, until the server had none left for anybody.
 */
class TokenClient extends Client {
  constructor(config?: ClientConfig) {
    super(config);
    // Not in the types of pg. `stream` is read late, because TLS replaces it
    const { connection } = this as unknown as {
      connection: NodeJS.EventEmitter & { stream: { destroy(): void } };
    };
    connection.on("error", () => connection.stream.destroy());
  }
}

/**
 * Connections to Postgres, for the app and for the migrations. With "aws-iam" the password is a
 * token that lasts 15 minutes, made from the AWS credentials and the region of the process.
 */
export function createPool(
  url: string,
  auth: "aws-iam" | undefined,
  { onLostConnection, ...options }: PoolOptions,
) {
  const pool =
    auth === "aws-iam"
      ? createTokenPool(url, options)
      : new Pool({
          connectionString: url,
          connectionTimeoutMillis: options.connectionTimeoutMillis,
        });

  // The server can close an idle connection, and a platform that freezes the process between
  // requests finds it closed when it wakes up. Without a listener that would stop the process; the
  // pool replaces the connection. Only these two fields, because pg adds the client to the error,
  // with its password.
  pool.on("error", ({ code, message }: NodeJS.ErrnoException) =>
    onLostConnection({ code, message }),
  );

  return pool;
}

function createTokenPool(
  url: string,
  {
    connectionTimeoutMillis,
    createSigner = (config) => new Signer(config),
  }: Omit<PoolOptions, "onLostConnection">,
) {
  // In parts and not as `connectionString`, because pg would take the password from there
  const parts = URL.parse(url);
  // `new URL` would throw an error that contains the whole address, and Node would log it
  if (!parts) throw new Error("DATABASE_URL is not a valid URL");
  const { hostname, port, username, pathname, searchParams } = parts;
  // pg would take what is missing from elsewhere, such as the database on this machine
  if (!hostname || !username) {
    throw new Error(
      "DATABASE_URL needs a host and a user with DB_AUTH=aws-iam",
    );
  }
  // Empty is not the same as missing: the signer would use it
  if (process.env.AWS_REGION === "") throw new Error("AWS_REGION is empty");
  const server = {
    // A URL has an IPv6 address in brackets, a connection doesn't
    host: hostname.replace(/^\[(.+)\]$/, "$1"),
    port: Number(port || 5432),
    user: decodeURIComponent(username),
  };
  const signer = createSigner({
    hostname: server.host,
    port: server.port,
    username: server.user,
  });

  return new Pool({
    Client: TokenClient,
    ...server,
    database: decodeURIComponent(pathname.slice(1)),
    // pg calls it for each new connection
    password: () => signer.getAuthToken(),
    ssl: { rejectUnauthorized: searchParams.get("sslmode") !== "no-verify" },
    connectionTimeoutMillis,
  });
}
