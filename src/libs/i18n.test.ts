import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { detectLocale, translate } from "./i18n";

describe("translate", () => {
  const messages = {
    hello: "Hi {name}",
    "items#zero": "Nothing",
    "items#one": "One item",
    "items#other": "{count} items",
  };

  it("fills in the parameters", () => {
    expect(translate("en", messages, "hello", { name: "Ada" })).toBe("Hi Ada");
  });

  it("picks the plural form from the count", () => {
    const items = (count: number) =>
      translate("en", messages, "items", { count });

    expect([0, 1, 5].map(items)).toEqual(["Nothing", "One item", "5 items"]);
  });

  it("shows the key when a text is missing", () => {
    expect(translate("en", messages, "gone")).toBe("gone");
  });
});

describe("detectLocale", () => {
  beforeEach(() => {
    window.location.href = "http://localhost:3000/";
  });

  afterEach(() => {
    localStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("takes the locale from the address, remembers it and cleans the address", () => {
    window.history.replaceState(null, "", "/en/todo?done=true");

    expect(detectLocale()).toBe("en");
    expect(location.pathname + location.search).toBe("/todo?done=true");
    expect(detectLocale()).toBe("en");
  });

  it("never turns the rest of the address into another site", () => {
    window.history.replaceState(null, "", "/en//example.com");

    detectLocale();

    expect(location.pathname).toBe("/example.com");
  });
});
