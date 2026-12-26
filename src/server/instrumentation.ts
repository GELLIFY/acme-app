// First, because everything below reads the environment
import "@/load-env";

import { trace } from "@opentelemetry/api";
import {
  defaultResource,
  envDetector,
  resourceFromAttributes,
} from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from "@opentelemetry/semantic-conventions";
import { env } from "@/env";
import { ATTR_DEPLOYMENT_ENVIRONMENT_NAME } from "@/shared/constants/semantic-conventions";

// The exporter, sampler and propagators come from the standard OTEL_* variables,
// so any OpenTelemetry backend works without code changes.
const sdk = new NodeSDK({
  // OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES win over these values
  resource: defaultResource().merge(
    resourceFromAttributes({
      [ATTR_SERVICE_NAME]: process.env.npm_package_name ?? "acme-app",
      [ATTR_SERVICE_VERSION]:
        process.env.RELEASE ?? process.env.npm_package_version ?? "1.0.0",
      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: env.APP_ENV || env.NODE_ENV,
    }),
  ),
  resourceDetectors: [envDetector],
  // Logs are exported by pino, see src/server/logger.ts
  logRecordProcessors: [],
});

sdk.start();

/** Sends the traces that wait in memory. A slow or broken backend must not hold up the app. */
export async function flushTraces() {
  const proxy = trace.getTracerProvider() as {
    getDelegate?: () => { forceFlush?: () => Promise<void> };
  };
  const sent = proxy
    .getDelegate?.()
    .forceFlush?.()
    .catch(() => {});
  if (!sent) return;
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, 1000);
  });
  await Promise.race([sent, limit]);
  clearTimeout(timer);
}
