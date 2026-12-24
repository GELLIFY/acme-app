import { browserLogger } from "@/libs/logger/browser-logger";
import { reportErrorStackTrace } from "@/shared/helpers/report-error-stack-trace";

// Set up error tracking
window.onerror = (message, source, lineno, colno, error) => {
  const err = error || new Error(message as string);
  reportErrorStackTrace(err);
  const text = typeof message === "string" ? message : message.type;
  browserLogger.error(`Unhandled error: ${text}`, err, {
    source: "window.onerror",
    sourceFile: source,
    line: lineno,
    column: colno,
  });
};

window.onunhandledrejection = (event) => {
  const err = new Error(event.reason || "Unknown rejection reason");
  reportErrorStackTrace(err);
  browserLogger.error("Unhandled promise rejection", err, {
    source: "window.onunhandledrejection",
    event: event,
  });
};
