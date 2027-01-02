import { DiagLogLevel, diag, metrics } from "@opentelemetry/api";
import { envDetector } from "@opentelemetry/resources";
import { core, NodeSDK } from "@opentelemetry/sdk-node";
import type { Report } from "./report";

// Units as OpenTelemetry writes them: https://ucum.org
const units = { count: "1", ratio: "1", rounds: "1", seconds: "s" };

/** What goes to the telemetry backend. A number that isn't known is left out, not sent as zero. */
export function toMetrics({ measures }: Report) {
  return measures.flatMap((measure) =>
    "values" in measure
      ? [
          ...Object.entries(measure.values).map(([key, value]) => ({
            name: `${measure.name}.${key}`,
            unit: key === "reached_three" ? "1" : units[measure.unit],
            description: measure.label,
            value,
          })),
          {
            name: `${measure.name}.cases`,
            unit: "1",
            description: `How many things this was counted on. ${measure.label}`,
            value: measure.cases,
          },
        ]
      : [],
  );
}

/**
 * Sends the numbers once, with the exporter that the app uses too: it reads the standard OTEL_*
 * variables. Returns how many it sent, and throws when the backend didn't take them.
 */
export async function send(report: Report): Promise<number> {
  const numbers = toMetrics(report);
  if (numbers.length === 0) return 0;

  // Only metrics, and always, whatever else is set for the app
  process.env.OTEL_SDK_DISABLED = "false";
  process.env.OTEL_METRICS_EXPORTER = "otlp";
  process.env.OTEL_TRACES_EXPORTER = "none";
  process.env.OTEL_LOGS_EXPORTER = "none";
  // OpenTelemetry never throws for a failed export. It only tells this handler
  const errors: string[] = [];
  core.setGlobalErrorHandler((error) => {
    errors.push(
      typeof error === "string" ? error : (error.message ?? "unknown error"),
    );
  });
  const sdk = new NodeSDK({
    // Its own, so that these numbers never mix with the app's. Given like this, it wins over
    // OTEL_SERVICE_NAME
    serviceName: `${report.repository}-delivery`,
    // Not the others: they add the name of the machine and of who is signed in there
    resourceDetectors: [envDetector],
  });
  // A backend can also answer that all is well and that it dropped some. That is only logged
  const ignore = () => {};
  diag.setLogger(
    {
      error: ignore,
      info: ignore,
      debug: ignore,
      verbose: ignore,
      warn: (message, ...details) => {
        const answer = details.join(" ");
        const [, dropped] = /"rejectedDataPoints":"?(\d+)/.exec(answer) ?? [];
        if (Number(dropped) > 0) errors.push(`${message} ${answer}`);
      },
    },
    { logLevel: DiagLogLevel.WARN, suppressOverrideMessage: true },
  );
  sdk.start();
  const meter = metrics.getMeter("delivery");
  for (const { name, unit, description, value } of numbers) {
    meter.createGauge(name, { unit, description }).record(value);
  }
  await sdk.shutdown();
  if (errors.length) {
    throw new Error(
      `The telemetry backend didn't take them. Check OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_HEADERS. ${errors[0]}`,
    );
  }
  return numbers.length;
}
