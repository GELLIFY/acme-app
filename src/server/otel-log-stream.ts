import { type LogAttributes, logs } from "@opentelemetry/api-logs";
import pino from "pino";
import { service } from "./service";

/** pino counts 10, 20, 30… from trace to fatal, and OpenTelemetry 1, 5, 9… */
const severityOf = (level: number) => Math.floor(level / 10) * 4 - 3;

// OpenTelemetry has its own place for these
const known = new Set([
  ...Object.keys(service),
  "trace_id",
  "span_id",
  "trace_flags",
]);

/**
 * Hands pino's lines to OpenTelemetry, which sends them on like the traces and metrics. It runs in
 * the same thread, so a platform that freezes the app can't lose any, see `flushTelemetry`.
 */
export const otelLogStream = {
  write(line: string) {
    const { level, time, msg, ...rest } = JSON.parse(line);
    const attributes = Object.fromEntries(
      Object.entries(rest).filter(([name]) => !known.has(name)),
    ) as LogAttributes;
    // Reads the current span by itself, to connect the log with its trace
    logs.getLogger("app").emit({
      timestamp: time,
      severityNumber: severityOf(level),
      severityText: pino.levels.labels[level],
      body: msg,
      attributes,
    });
  },
};
