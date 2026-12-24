import { describe, expect, it } from "bun:test";
import { createServer } from "node:net";
import {
  databaseName,
  findFreePort,
  hostName,
  preferredPort,
  resolveBranch,
} from "./worktree";

describe("databaseName", () => {
  it("maps main to main", () => {
    expect(databaseName("main")).toBe("main");
  });

  it("slugifies special characters", () => {
    expect(databaseName("feat/My-Thing!")).toBe("main_feat_my_thing");
  });

  it("truncates to 63 characters for very long branch names", () => {
    const longBranch = `feat/${"a".repeat(100)}`;
    expect(databaseName(longBranch).length).toBeLessThanOrEqual(63);
  });
});

describe("hostName", () => {
  it("maps main to localhost", () => {
    expect(hostName("main")).toBe("localhost");
  });

  it("slugifies special characters", () => {
    expect(hostName("feat/My-Thing!")).toBe("acme-feat-my-thing.localhost");
  });

  it("keeps the label within the 63 characters DNS allows", () => {
    const [label] = hostName(`feat/${"a".repeat(100)}`).split(".");
    expect(label?.length).toBeLessThanOrEqual(63);
  });
});

describe("preferredPort", () => {
  it("maps main to 3000", () => {
    expect(preferredPort("main")).toBe(3000);
  });

  it("maps other branches into [3001, 4000]", () => {
    const port = preferredPort("feat/my-thing");
    expect(port).toBeGreaterThanOrEqual(3001);
    expect(port).toBeLessThanOrEqual(4000);
  });

  it("is deterministic for the same branch", () => {
    expect(preferredPort("feat/my-thing")).toBe(preferredPort("feat/my-thing"));
  });
});

describe("findFreePort", () => {
  it("skips a port that is in use", async () => {
    const server = createServer();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");

    expect(await findFreePort(address.port)).toBeGreaterThan(address.port);
    server.close();
  });
});

describe("resolveBranch", () => {
  it("returns the git branch when not detached", () => {
    expect(resolveBranch("feat/x", "/any/dir")).toBe("feat/x");
  });

  it("falls back to the worktree dir name on detached HEAD", () => {
    expect(resolveBranch("HEAD", "/Users/x/worktrees/fix-login")).toBe(
      "fix-login",
    );
  });
});
