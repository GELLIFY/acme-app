import { expect, it, test } from "bun:test";
import { letIn, readFront } from "./front";

it("takes the secret away before the app, and writes the address", () => {
  const headers = new Headers({
    "x-origin-secret": "the secret",
    "x-forwarded-for": "6.6.6.6",
    accept: "text/html",
  });

  expect(
    letIn(readFront({ ORIGIN_SECRET: "the secret" }), headers, "1.2.3.4"),
  ).toBe(true);
  expect(Object.fromEntries(headers)).toEqual({
    accept: "text/html",
    "x-forwarded-for": "1.2.3.4",
  });
});

it("takes the header away also when no secret is set", () => {
  const headers = new Headers({ "x-origin-secret": "anything" });
  expect(letIn(readFront({}), headers, "1.2.3.4")).toBe(true);
  expect(headers.has("x-origin-secret")).toBe(false);
});

it("leaves no address of the caller when the connection has none", () => {
  const headers = new Headers({ "x-forwarded-for": "6.6.6.6" });
  expect(letIn(readFront({}), headers, undefined)).toBe(true);
  expect(headers.has("x-forwarded-for")).toBe(false);
});

test.each([
  "secret\n",
  "secret\r\n",
  " secret",
  "secret ",
  " ",
  "sécret",
  "a\tb",
])("refuses ORIGIN_SECRET=%j, which no request can match", (ORIGIN_SECRET) => {
  let message = "";
  try {
    readFront({ ORIGIN_SECRET });
  } catch (error) {
    message = String(error);
  }
  expect(message).toContain("ORIGIN_SECRET can't be sent in a header");
  expect(message).not.toContain("cret\n");
});

test.each(["s", "two words", "aZ09+/=_-~!"])(
  "accepts ORIGIN_SECRET=%j",
  (ORIGIN_SECRET) => {
    const headers = new Headers({ "x-origin-secret": ORIGIN_SECRET });
    expect(letIn(readFront({ ORIGIN_SECRET }), headers, "::1")).toBe(true);
  },
);
