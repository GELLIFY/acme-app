// First, because everything below reads the environment
import "@/load-env";

import { randomUUID } from "node:crypto";
import { metrics, trace } from "@opentelemetry/api";
import { logs } from "@opentelemetry/api-logs";
import {
  defaultResource,
  envDetector,
  resourceFromAttributes,
} from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { service } from "./service";

// Logs, traces and metrics. The exporters, sampler and propagators come from the standard OTEL_*
// variables, so any OpenTelemetry backend works without code changes.
const sdk = new NodeSDK({
  // OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES win over these values
  resource: defaultResource().merge(
    resourceFromAttributes({
      ...service,
      // Each process counts its own metrics, and without this they would overwrite each other
      "service.instance.id": randomUUID(),
    }),
  ),
  resourceDetectors: [envDetector],
});

sdk.start();

type Provider = { forceFlush?: () => Promise<void> };

/**
 * Sends what waits in memory, for when the app is about to stop or freeze. A slow or broken
 * backend must not hold it up.
 */
export async function flushTelemetry() {
  const tracer = trace.getTracerProvider() as { getDelegate?: () => Provider };
  const providers = [
    tracer.getDelegate?.(),
    logs.getLoggerProvider() as Provider,
    metrics.getMeterProvider() as Provider,
  ];
  const sent = Promise.allSettled(
    providers.map(async (p) => p?.forceFlush?.()),
  );
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, 1000);
  });
  await Promise.race([sent, limit]);
  clearTimeout(timer);
}
