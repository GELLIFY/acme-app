import { afterEach, describe, expect, it } from "bun:test";
import { type LogRecord, logs, SeverityNumber } from "@opentelemetry/api-logs";

import { serverLogger } from "./logger";

afterEach(() => logs.disable());

describe("server logs", () => {
  it("go to OpenTelemetry with their level, text and context", () => {
    const sent: LogRecord[] = [];
    logs.disable();
    logs.setGlobalLoggerProvider({
      getLogger: () => ({
        emit: (record) => sent.push(record),
        enabled: () => true,
      }),
    });

    // The browser can send any field, also ones that pino uses itself
    const context = { path: "/todos", level: "high", time: "yesterday" };
    serverLogger.warn("Slow request", context);
    serverLogger.error("Broken", new Error("no database"));

    expect(sent[0]?.timestamp).toBeUndefined();
    expect(sent).toMatchObject([
      {
        body: "Slow request",
        severityNumber: SeverityNumber.WARN,
        severityText: "warn",
        attributes: { path: "/todos", source: "server" },
      },
      {
        body: "Broken",
        severityNumber: SeverityNumber.ERROR,
        attributes: { error: { message: "no database" } },
      },
    ]);
  });
});
