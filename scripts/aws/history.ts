// Which versions of a function a stage can go back to. They are in the description of the alias
// "live", next to the version it points to: AWS changes both in one request, so they always agree.

/** A version of the function, which never changes, and the image it runs. */
export type Version = { version: string; digest: string };

// The description has at most 256 characters
const kept = 10;
const start = "Before this: ";

/** The versions that were live before, newest first. Undefined when nothing was released yet. */
export function readHistory(description = "") {
  if (!description.startsWith(start)) return undefined;
  return description.slice(start.length).match(/\d+/g)?.map(String) ?? [];
}

export const writeHistory = (versions: string[]) =>
  start + (versions.slice(0, kept).join(", ") || "nothing");

/**
 * The history once `next` is live instead of `current`. Going back must lead to another image, so a
 * release of the same one, such as after a change of settings, leaves the history as it was.
 */
export function historyAfterRelease(
  current: Version,
  history: string[] | undefined,
  next: Version,
) {
  // The function's first version has no settings, so it never worked
  if (!history) return [];
  return current.digest === next.digest
    ? history
    : [current.version, ...history];
}

/**
 * Where `back` goes, and what is left to go back to from there. The version it leaves is not in it:
 * going back twice must not return to what was wrong.
 */
export function stepBack(history: string[] | undefined) {
  const [version, ...rest] = history ?? [];
  if (!version) throw new Error("There is no earlier image to go back to");
  return { version, history: rest };
}
