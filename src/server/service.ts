import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from "@opentelemetry/semantic-conventions";
import { env } from "@/env";
import { ATTR_DEPLOYMENT_ENVIRONMENT_NAME } from "@/shared/constants/semantic-conventions";

/** Where logs, traces and metrics come from, so production never mixes with a preview. */
export const service = {
  [ATTR_SERVICE_NAME]: process.env.npm_package_name ?? "acme-app",
  [ATTR_SERVICE_VERSION]:
    process.env.RELEASE ?? process.env.npm_package_version ?? "1.0.0",
  [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: env.APP_ENV || env.NODE_ENV,
};
