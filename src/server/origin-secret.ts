import { timingSafeEqual } from "node:crypto";

/** Whether the request carries the secret, or none is asked for. Takes the same time for any guess. */
export function hasOriginSecret(
  secret: string | undefined,
  sent: string | undefined,
): boolean {
  if (!secret) return true;
  const expected = Buffer.from(secret);
  const received = Buffer.from(sent ?? "");
  return (
    received.length === expected.length && timingSafeEqual(received, expected)
  );
}
