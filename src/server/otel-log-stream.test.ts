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

    serverLogger.warn("Slow request", { path: "/todos" });
    serverLogger.error("Broken", new Error("no database"));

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
