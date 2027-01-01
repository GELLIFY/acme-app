import { hasOriginSecret, readOriginSecret } from "./origin-secret";
import { readProxy, visitorAddress } from "./visitor";

/** Reads what stands in front of the server. Throws on a setting that can't work. */
export const readFront = (env: {
  TRUST_PROXY?: string;
  ORIGIN_SECRET?: string;
}) => ({
  proxy: readProxy(env.TRUST_PROXY),
  secret: readOriginSecret(env.ORIGIN_SECRET),
});

/**
 * Whether a request may go on to the app. If so, its headers are then as the app may see them:
 * without the secret, and with the visitor's address in `x-forwarded-for`, where Better Auth looks
 * for it to limit sign-in attempts. Always written here, because a caller can send it too.
 */
export function letIn(
  { proxy, secret }: ReturnType<typeof readFront>,
  headers: Headers,
  connection: string | undefined,
): boolean {
  if (!hasOriginSecret(secret, headers.get("x-origin-secret"))) return false;
  headers.delete("x-origin-secret");

  const visitor = visitorAddress(proxy, headers, connection);
  if (visitor) headers.set("x-forwarded-for", visitor);
  else headers.delete("x-forwarded-for");
  return true;
}
