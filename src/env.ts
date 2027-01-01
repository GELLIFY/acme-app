import { createEnv } from "@t3-oss/env-core";
import * as z from "zod";

export const env = createEnv({
  /**
   * Specify your environment variables schema here. The server checks it when it starts, and the
   * build doesn't need it. The browser can't import this file.
   */
  server: {
    DATABASE_URL: z.string().min(1, "url is required"),
    // "aws-iam" signs in to DATABASE_URL with a short AWS token instead of a password
    DB_AUTH: z.enum(["aws-iam"]).optional(),
    // Host of an Aurora DSQL cluster. When set, it is used instead of DATABASE_URL.
    DSQL_ENDPOINT: z.string().optional(),
    // "1" runs a query again when the database rejects it because of a simultaneous change
    DB_RETRY: z.string().optional(),
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    APP_ENV: z.string().optional(),

    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: z.url().default("http://localhost:3000"),
    RESEND_API_KEY: z.string().min(1),

    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().default("http://localhost:4318"),
    OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: z
      .string()
      .default("http://localhost:4318/v1/logs"),
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: z
      .string()
      .default("http://localhost:4318/v1/traces"),
    OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: z.string().default("http/protobuf"),
    OTEL_TRACES_SAMPLER: z.string().default("parentbased_traceidratio"),
    OTEL_TRACES_SAMPLER_ARG: z.string().default("0.05"),
  },

  runtimeEnv: process.env,
  /** For commands that load the server code without running it, such as `auth:generate`. */
  skipValidation:
    !!process.env.SKIP_ENV_VALIDATION || process.env.NODE_ENV === "test",
  /**
   * Makes it so that empty strings are treated as undefined. `SOME_VAR: z.string()` and
   * `SOME_VAR=''` will throw an error.
   */
  emptyStringAsUndefined: true,
});
