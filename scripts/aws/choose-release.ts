import type { Release } from "./release";

/**
 * The release to go back to: the one asked for, or else the one before the current. An id finds only
 * that release, and a commit its newest one. `releases` is newest first.
 */
export function chooseRelease(
  releases: Release[],
  current: Release | undefined,
  wanted: string,
): Release {
  if (wanted) {
    const found = releases.find(({ id }) =>
      wanted.includes("-")
        ? id === wanted
        : id.split("-")[0] === wanted.slice(0, 7),
    );
    if (!found) throw new Error(`There is no release ${wanted}`);
    if (found.version === current?.version) {
      throw new Error(`${found.id} is already live`);
    }
    return found;
  }
  const previous = releases.find(
    ({ version }) => current && Number(version) < Number(current.version),
  );
  if (!previous) throw new Error("There is no earlier release");
  return previous;
}
