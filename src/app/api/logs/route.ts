import { type NextRequest, NextResponse } from "next/server";
import { serverLogger } from "@/libs/logger/pino-logger";
import { browserLogsSchema } from "@/shared/validators/telemetry.schema";

export async function POST(request: NextRequest) {
  try {
    const raw = await request.text();
    if (raw.length > 256_000) {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return NextResponse.json(
        { error: "Invalid logs payload" },
        { status: 400 },
      );
    }

    const parsed = browserLogsSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid logs payload" },
        { status: 400 },
      );
    }
    const logs = parsed.data;

    for (const logEntry of logs) {
      const { level, message, context, error } = logEntry;

      // Enrich with server-side context
      const enrichedContext = {
        ...context,
        source: "browser", // Flag this log as coming from the client
        userAgent: request.headers.get("user-agent"),
        referer: request.headers.get("referer"),
      };

      // Re-construct the error object on the server
      let err: Error | undefined;
      if (error) {
        err = new Error(error.message);
        err.name = error.name ?? "Error";
        err.stack = error.stack;
      }

      // Use our server-side logger to forward the log
      switch (level) {
        case "debug":
          serverLogger.debug(message, enrichedContext);
          break;
        case "info":
          serverLogger.info(message, enrichedContext);
          break;
        case "warn":
          serverLogger.warn(message, enrichedContext);
          break;
        case "error": {
          serverLogger.error(message, err, enrichedContext);
          break;
        }
        default:
          serverLogger.info(message, enrichedContext);
      }
    }

    return NextResponse.json({ success: true, processed: logs.length });
  } catch (error) {
    // Log errors from the logging endpoint itself
    serverLogger.error("Failed to process browser logs", error as Error);
    return NextResponse.json(
      { error: "Failed to process browser logs" },
      { status: 500 },
    );
  }
}
