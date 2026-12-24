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
import { initializeLogsExporter } from "@/libs/logger/log-exporter";
import { ATTR_DEPLOYMENT_ENVIRONMENT_NAME } from "@/shared/constants/semantic-conventions";

initializeLogsExporter();

// The exporter, sampler and propagators come from the standard OTEL_* variables,
// so any OpenTelemetry backend works without code changes.
const sdk = new NodeSDK({
  // OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES win over these values
  resource: defaultResource().merge(
    resourceFromAttributes({
      [ATTR_SERVICE_NAME]: process.env.npm_package_name ?? "acme-app",
      [ATTR_SERVICE_VERSION]: process.env.npm_package_version ?? "1.0.0",
      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: env.APP_ENV || env.NODE_ENV,
    }),
  ),
  resourceDetectors: [envDetector],
  // Logs already have their own exporter, initialized above
  logRecordProcessors: [],
});

sdk.start();
