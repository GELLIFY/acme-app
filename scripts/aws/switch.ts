import type { Version } from "./history";

/** What a switch does on AWS. The tests replace it. */
export type Actions = {
  /** Asks the new version directly. Throws when it isn't healthy. */
  checkVersion: () => Promise<void>;
  /** Gives it to visitors. */
  move: () => Promise<void>;
  /** Asks the public address. Throws when it isn't healthy. */
  checkAddress: () => Promise<void>;
  /** Gives visitors the version from before. */
  putBack: () => Promise<void>;
};

const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Gives visitors another version, and the one from before again if it doesn't work. The version has
 * to answer by itself first: the public address doesn't say which version answered.
 */
export async function switchVersion(
  from: Version["version"],
  to: Version["version"],
  { checkVersion, move, checkAddress, putBack }: Actions,
) {
  try {
    await checkVersion();
  } catch (error) {
    throw new Error(
      `Version ${to} doesn't work, so visitors still get version ${from}. ${reason(error)}`,
      { cause: error },
    );
  }
  await move();
  try {
    await checkAddress();
  } catch (error) {
    try {
      await putBack();
    } catch (second) {
      throw new Error(
        `Version ${to} doesn't work at the address, and putting version ${from} back failed too. ${reason(error)}. ${reason(second)}`,
        { cause: second },
      );
    }
    throw new Error(
      `Version ${to} doesn't work at the address, so version ${from} is back. ${reason(error)}`,
      { cause: error },
    );
  }
}
