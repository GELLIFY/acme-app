import { describe, expect, it } from "bun:test";

import { type Actions, switchVersion } from "./switch";

/** Notes what was done. The steps in `broken` fail. */
function actions(...broken: (keyof Actions)[]) {
  const done: string[] = [];
  const act = (name: keyof Actions) => async () => {
    done.push(name);
    if (broken.includes(name)) throw new Error(`${name} failed`);
  };
  return {
    done,
    steps: {
      checkVersion: act("checkVersion"),
      move: act("move"),
      checkAddress: act("checkAddress"),
      putBack: act("putBack"),
    },
  };
}

describe("switchVersion", () => {
  it("checks the version, gives it to visitors and checks the address", async () => {
    const { done, steps } = actions();
    await switchVersion("2", "3", steps);
    expect(done).toEqual(["checkVersion", "move", "checkAddress"]);
  });

  it("gives visitors nothing that doesn't work by itself", async () => {
    const { done, steps } = actions("checkVersion");
    await expect(switchVersion("2", "3", steps)).rejects.toThrow(
      "visitors still get version 2. checkVersion failed",
    );
    expect(done).toEqual(["checkVersion"]);
  });

  it("puts nothing back when it couldn't switch", async () => {
    const { done, steps } = actions("move");
    await expect(switchVersion("2", "3", steps)).rejects.toThrow("move failed");
    expect(done).toEqual(["checkVersion", "move"]);
  });

  it("puts the version from before back, and still fails", async () => {
    const { done, steps } = actions("checkAddress");
    await expect(switchVersion("2", "3", steps)).rejects.toThrow(
      "version 2 is back. checkAddress failed",
    );
    expect(done).toEqual(["checkVersion", "move", "checkAddress", "putBack"]);
  });

  it("says so when putting it back fails too", async () => {
    const { steps } = actions("checkAddress", "putBack");
    await expect(switchVersion("2", "3", steps)).rejects.toThrow(
      "putting version 2 back failed too. checkAddress failed. putBack failed",
    );
  });
});
