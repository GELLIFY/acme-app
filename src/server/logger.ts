import { createRequire } from "node:module";
import { trace } from "@opentelemetry/api";
import pino, { type LoggerOptions } from "pino";
import { env } from "@/env";
import { otelLogStream } from "./otel-log-stream";
import { service } from "./service";

type LogContext = Record<string, unknown>;

const environment = env.NODE_ENV;
const level = environment === "production" ? "info" : "debug";

// pino looks for a transport next to the file that asks for it, and in the dev
// server that file exists only in memory
const { resolve } = createRequire(import.meta.url);

const options: LoggerOptions = {
  level,
  base: service,

  // Redact sensitive information in production
  ...(environment === "production" && {
    redact: {
      paths: ["password", "token", "apiKey", "*.password", "*.token"],
      remove: true,
    },
  }),

  mixin: () => {
    const span = trace.getActiveSpan();
    const ctx = span?.spanContext();
    return {
      trace_id: ctx?.traceId,
      span_id: ctx?.spanId,
      trace_flags: ctx?.traceFlags,
      source: "server",
    };
  },
};

/** Every platform collects stdout. In development the lines are made easy to read. */
const stdout = () =>
  environment === "development"
    ? pino.transport({
        target: resolve("pino-pretty"),
        options: { colorize: true },
      })
    : pino.destination(1);

/** The same on every platform: the OTEL_* variables say where OpenTelemetry sends the logs. */
export const pinoLogger = pino(
  options,
  pino.multistream([
    { level, stream: otelLogStream },
    ...(environment === "test" ? [] : [{ level, stream: stdout() }]),
  ]),
);

/**
 * An error as it may be logged. Drizzle puts a failed query's values in the message, and Postgres
 * puts them in the cause's details. They can be personal data, so both stay out.
 */
export function describeError({ name, message, stack, cause }: Error) {
  const safe = message.replace(/\nparams: [\s\S]*$/, "");
  return {
    name,
    message: safe,
    stack: stack?.replace(message, () => safe),
    ...(cause instanceof Error && {
      cause: {
        name: cause.name,
        message: cause.message,
        code: "code" in cause ? cause.code : undefined,
      },
    }),
  };
}

export class PinoLogger {
  constructor(private readonly logger = pinoLogger) {}

  private enrich(context: LogContext = {}): LogContext {
    return { ...context };
  }

  info(message: string, context?: LogContext) {
    this.logger.info(this.enrich(context), message);
  }
  debug(message: string, context?: LogContext) {
    this.logger.debug(this.enrich(context), message);
  }
  warn(message: string, context?: LogContext) {
    this.logger.warn(this.enrich(context), message);
  }
  error(message: string, error?: Error, context?: LogContext) {
    const enriched = this.enrich(context);
    if (error) {
      enriched.error = describeError(error);
    }
    this.logger.error(enriched, message);
  }
}

export const serverLogger = new PinoLogger();
