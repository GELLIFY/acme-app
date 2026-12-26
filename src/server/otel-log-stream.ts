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
  // With this, pino sets `lastLevel` before each line
  [Symbol.for("pino.metadata")]: true,
  lastLevel: 0,

  write(line: string) {
    // A log can have fields with these names too, and in the line they win over pino's own
    const { level: _level, time: _time, msg, ...rest } = JSON.parse(line);
    const attributes = Object.fromEntries(
      Object.entries(rest).filter(([name]) => !known.has(name)),
    ) as LogAttributes;
    // Reads the current span by itself, to connect the log with its trace
    logs.getLogger("app").emit({
      severityNumber: severityOf(this.lastLevel),
      severityText: pino.levels.labels[this.lastLevel],
      body: msg,
      attributes,
    });
  },
};
