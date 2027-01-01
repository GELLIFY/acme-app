import { isIP } from "node:net";

/** What stands in front of the server and says who the visitor is. */
export type Proxy =
  /** Only what connects to the server. */
  | { kind: "none" }
  /** A proxy that writes the address in this header, or inside the JSON there. */
  | { kind: "header"; name: string; path: string[] }
  /** Proxies that each add the address they see at the end of `x-forwarded-for`. */
  | { kind: "chain"; trusted: number };

/**
 * A number of proxies, or the name of a header and maybe a path in its JSON. The name needs a hyphen:
 * otherwise `false` or `none` would be a header that every caller can send.
 */
const proxySetting =
  /^(?:[1-9]\d?|(?!no-)[a-z]\w*(?:-\w+)+(?::[\w-]+(?:\.[\w-]+)*)?)$/i;

/** Reads `TRUST_PROXY`, see `.env.example`. */
export function readProxy(setting: string | undefined): Proxy {
  if (!setting) return { kind: "none" };
  // Guessing would mean believing the wrong header
  if (!proxySetting.test(setting)) {
    throw new Error(
      `TRUST_PROXY is "${setting}". Leave it unset for no proxy. Otherwise use a number of proxies from 1 to 99, or the name of a header with a hyphen in it, such as x-viewer-ip`,
    );
  }
  if (/^\d+$/.test(setting)) return { kind: "chain", trusted: Number(setting) };
  const [name = "", path] = setting.split(":");
  return { kind: "header", name, path: path?.split(".") ?? [] };
}

/**
 * One address in the form that Better Auth reads, without port, brackets or zone, and IPv4 inside
 * IPv6 as IPv4. Undefined if the text is anything else, such as a list.
 */
export function parseAddress(text: string): string | undefined {
  const [, inBrackets, withPort] =
    /^(?:\[([^\]]+)\](?::\d+)?|([\d.]+):\d+)$/.exec(text.trim()) ?? [];
  const address = (inBrackets ?? withPort ?? text.trim()).replace(/%.*$/, "");
  const version = isIP(address);
  if (version !== 6) return version === 4 ? address : undefined;
  // A URL has every form of the same address in one way, and IPv4 inside IPv6 as two numbers
  const same = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const [, high, low] = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(same) ?? [];
  if (!high || !low) return same;
  return [high, low]
    .map((part) => Number.parseInt(part, 16))
    .flatMap((part) => [part >> 8, part & 255])
    .join(".");
}

function readPath(json: string, path: string[]): string {
  try {
    let value: unknown = JSON.parse(json);
    for (const key of path) value = (value as Record<string, unknown>)[key];
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

function fromProxy(proxy: Proxy, headers: Headers): string {
  switch (proxy.kind) {
    case "none":
      return "";
    case "header": {
      // Sent twice, it is a list and so no address: one of the two could be the caller's
      const value = headers.get(proxy.name) ?? "";
      return proxy.path.length > 0 ? readPath(value, proxy.path) : value;
    }
    case "chain":
      // With fewer entries than proxies, the caller went around one of them
      return (
        (headers.get("x-forwarded-for") ?? "").split(",").at(-proxy.trusted) ??
        ""
      );
  }
}

/**
 * The visitor's address. The connection's own if the proxy says none that can be used, and never
 * text that only the caller can have written.
 */
export const visitorAddress = (
  proxy: Proxy,
  headers: Headers,
  connection: string | undefined,
): string | undefined =>
  parseAddress(fromProxy(proxy, headers)) ?? parseAddress(connection ?? "");
