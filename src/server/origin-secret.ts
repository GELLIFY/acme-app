import { timingSafeEqual } from "node:crypto";

/**
 * Reads `ORIGIN_SECRET`. Stops at a value that no request could ever match, such as one with the line
 * break of the file it came from: every visitor would get 403 while the platform sees a healthy app.
 * It doesn't trim, so that the value here is exactly the one that the proxy has to send.
 */
export function readOriginSecret(
  setting: string | undefined,
): string | undefined {
  if (!setting) return undefined;
  if (!/^[!-~](?:[ -~]*[!-~])?$/.test(setting)) {
    // Without the value, because the platform keeps what the app prints
    throw new Error(
      "ORIGIN_SECRET can't be sent in a header: use only ASCII letters, digits and symbols, without a space or a line break at the start or the end",
    );
  }
  return setting;
}

/** Whether the request carries the secret, or none is asked for. Takes the same time for any guess. */
export function hasOriginSecret(
  secret: string | undefined,
  sent: string | null,
): boolean {
  if (!secret) return true;
  const expected = Buffer.from(secret);
  const received = Buffer.from(sent ?? "");
  return (
    received.length === expected.length && timingSafeEqual(received, expected)
  );
}
