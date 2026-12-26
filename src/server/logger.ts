import { createRequire } from "node:module";
import { trace } from "@opentelemetry/api";
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from "@opentelemetry/semantic-conventions";
import pino, { type LoggerOptions } from "pino";
import { env } from "@/env";
import { ATTR_DEPLOYMENT_ENVIRONMENT_NAME } from "@/shared/constants/semantic-conventions";

type LogContext = Record<string, unknown>;

const environment = env.NODE_ENV;

// Lambda freezes right after the response, so a worker thread would lose logs. There pino
// writes to stdout, which AWS collects.
const onLambda = !!process.env.AWS_LAMBDA_FUNCTION_NAME;

// pino looks for a transport next to the file that asks for it, and in the dev
// server that file exists only in memory
const { resolve } = createRequire(import.meta.url);

const createPinoConfig = (): LoggerOptions => ({
  level: environment === "production" ? "info" : "debug",
  // timestamp: pino.stdTimeFunctions.isoTime,

  // The otel transport adds these by itself. On Lambda each line has to say where it is from
  ...(onLambda && {
    base: {
      [ATTR_SERVICE_NAME]: "acme-app",
      [ATTR_SERVICE_VERSION]: process.env.RELEASE,
      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: env.APP_ENV,
    },
  }),

  // This configuration sets up a multi-transport logger.
  // In production, it sends info-level logs to otel collector
  // In development, it also sends debug-level logs to the console
  transport: onLambda
    ? undefined
    : {
        targets: [
          // Export to otel collector on prod
          ...(environment === "production"
            ? [
                {
                  // Always export to otel collector
                  target: resolve("pino-opentelemetry-transport"),
                  level: "info",
                  options: {
                    resourceAttributes: {
                      [ATTR_SERVICE_NAME]:
                        process.env.npm_package_name ?? "acme-app",
                      [ATTR_SERVICE_VERSION]:
                        process.env.npm_package_version ?? "1.0.0",
                      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]:
                        env.APP_ENV || environment,
                    },
                  },
                },
              ]
            : []),

          // Keep console output for development
          ...(environment === "development"
            ? [
                {
                  target: resolve("pino-pretty"),
                  level: "debug",
                  options: { colorize: true },
                },
              ]
            : []),
        ],
      },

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
      // The otel transport drops the two ids above unless this is set too
      trace_flags: ctx?.traceFlags,
      source: "server",
    };
  },
});

export const pinoLogger = pino(createPinoConfig());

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
