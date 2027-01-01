import { describe, expect, it } from "bun:test";

import { loadedImage } from "./images";

describe("loadedImage", () => {
  it("finds the image, with a name or without", () => {
    expect(loadedImage("Loaded image: app:release\n")).toBe("app:release");
    expect(loadedImage("Loaded image ID: sha256:abc\n")).toBe("sha256:abc");
  });

  it("refuses a file with none or several", () => {
    expect(() => loadedImage("")).toThrow("It has 0");
    expect(() => loadedImage("Loaded image: a:1\nLoaded image: b:1\n")).toThrow(
      "It has 2",
    );
  });
});
