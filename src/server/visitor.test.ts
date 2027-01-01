import { describe, expect, it, test } from "bun:test";
import { parseAddress, readProxy, visitorAddress } from "./visitor";

const connection = "::ffff:10.0.0.9";
const see = (
  setting: string | undefined,
  headers: [string, string][],
  from: string | undefined = connection,
) => visitorAddress(readProxy(setting), new Headers(headers), from);

describe("parseAddress", () => {
  test.each([
    ["1.2.3.4", "1.2.3.4"],
    [" 1.2.3.4 ", "1.2.3.4"],
    ["1.2.3.4:5678", "1.2.3.4"],
    ["::ffff:1.2.3.4", "1.2.3.4"],
    ["::FFFF:102:304", "1.2.3.4"],
    ["[::ffff:1.2.3.4]:80", "1.2.3.4"],
    ["2001:DB8:0:0::1", "2001:db8::1"],
    ["[2001:db8::1]", "2001:db8::1"],
    ["[2001:db8::1]:443", "2001:db8::1"],
    ["fe80::1%en0", "fe80::1"],
    ["::1", "::1"],
  ])("reads %p as %p", (text, address) => {
    expect(parseAddress(text)).toBe(address);
  });

  test.each([
    "",
    "unknown",
    "1.2.3",
    "1.2.3.4.5",
    "256.1.1.1",
    "0x7f.1",
    "1.2.3.4:",
    "1.2.3.4, 5.6.7.8",
    "2001:db8::1::2",
    "[1.2.3.4",
    "_hidden",
    "localhost:80",
  ])("refuses %p", (text) => {
    expect(parseAddress(text)).toBeUndefined();
  });
});

describe("with nothing in front", () => {
  it("ignores every header", () => {
    expect(
      see(undefined, [
        ["x-forwarded-for", "6.6.6.6"],
        ["x-real-ip", "6.6.6.6"],
      ]),
    ).toBe("10.0.0.9");
  });

  it("has no address when the connection is gone", () => {
    const headers = new Headers({ "x-forwarded-for": "6.6.6.6" });
    expect(
      visitorAddress(readProxy(undefined), headers, undefined),
    ).toBeUndefined();
  });
});

describe("with a header of the proxy", () => {
  it("believes that header and no other", () => {
    expect(
      see("X-Viewer-IP", [
        ["x-forwarded-for", "6.6.6.6"],
        ["x-viewer-ip", "2001:db8::7"],
      ]),
    ).toBe("2001:db8::7");
  });

  test.each([
    ["missing", []],
    ["empty", [["x-viewer-ip", ""]]],
    ["not an address", [["x-viewer-ip", "someone"]]],
    [
      "there twice",
      [
        ["x-viewer-ip", "6.6.6.6"],
        ["x-viewer-ip", "1.2.3.4"],
      ],
    ],
  ] as [string, [string, string][]][])(
    "uses the connection when it is %s",
    (_, headers) => {
      expect(
        see("x-viewer-ip", [["x-forwarded-for", "6.6.6.6"], ...headers]),
      ).toBe("10.0.0.9");
    },
  );

  it("finds the address inside JSON", () => {
    const setting = "x-context:http.sourceIp";
    const context = JSON.stringify({ http: { sourceIp: "1.2.3.4" } });
    expect(see(setting, [["x-context", context]])).toBe("1.2.3.4");
    for (const other of [
      "1.2.3.4",
      "null",
      "{}",
      '{"http":null}',
      '{"http":{"sourceIp":1}}',
      `${context}, ${context}`,
    ]) {
      expect(see(setting, [["x-context", other]])).toBe("10.0.0.9");
    }
  });
});

describe("with a chain of proxies", () => {
  const forwarded = (value: string): [string, string][] => [
    ["x-forwarded-for", value],
  ];

  test.each([
    ["1", "6.6.6.6, 1.2.3.4", "1.2.3.4"],
    ["1", "1.2.3.4", "1.2.3.4"],
    ["1", "6.6.6.6,[2001:db8::1]:443", "2001:db8::1"],
    ["2", "6.6.6.6, 1.2.3.4, 10.0.0.1", "1.2.3.4"],
    // Around one of the proxies
    ["2", "6.6.6.6", "10.0.0.9"],
    ["1", "", "10.0.0.9"],
    ["1", "6.6.6.6, ", "10.0.0.9"],
    ["1", "6.6.6.6, unknown", "10.0.0.9"],
    ["2", "6.6.6.6, , 10.0.0.1", "10.0.0.9"],
  ])("trusting %s, reads %p as %p", (setting, value, address) => {
    expect(see(setting, forwarded(value))).toBe(address);
  });

  it("joins several headers in their order", () => {
    expect(see("1", [...forwarded("6.6.6.6"), ...forwarded("1.2.3.4")])).toBe(
      "1.2.3.4",
    );
  });

  it("uses the connection when there is no header", () => {
    expect(see("1", [])).toBe("10.0.0.9");
  });
});

test.each([
  "false",
  "true",
  "none",
  "off",
  "no",
  "loopback",
  "no-proxy",
  "0",
  "-1",
  "1.5",
  "100",
  "x viewer",
  "x-",
  "x-a:",
  "x-a:b..c",
  ":a",
  "x-a, x-b",
])("refuses TRUST_PROXY=%p", (setting) => {
  expect(() => readProxy(setting)).toThrow(
    /^TRUST_PROXY is .* unset for no proxy.* with a hyphen/,
  );
});
