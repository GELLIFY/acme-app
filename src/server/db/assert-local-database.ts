const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Throw unless the connection string points at a database on this machine.
 *
 * Call it before anything that wipes data or rewrites tables: `DATABASE_URL` can
 * come from `.env.local`, `.env` or the shell, so it may point at a shared database.
 * To change a remote one on purpose, set `ALLOW_DB_RESET_HOST` to its exact host.
 */
export function assertLocalDatabase(
  connectionString: string,
  allowedHost = process.env.ALLOW_DB_RESET_HOST,
): void {
  const { hostname, searchParams } = new URL(connectionString);
  // pg lets `?host=` override the host in the URL
  const host = searchParams.get("host") ?? hostname;

  if (LOCAL_HOSTS.has(host) || (host && host === allowedHost)) return;

  throw new Error(
    `Refusing to change the database on "${host || "an unspecified host"}": it is not local. ` +
      "Set ALLOW_DB_RESET_HOST to that exact host if you really mean it.",
  );
}
