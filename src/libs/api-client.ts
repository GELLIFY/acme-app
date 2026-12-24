import { hc } from "hono/client";
import type { RestApi } from "@/server/api/rest/init";
import { getBaseUrl } from "./get-url";

/**
 * Typed client for the REST API. Paths, inputs and outputs come from the server's
 * route definitions, so a change there fails the typecheck here.
 *
 * Wrap calls in `parseResponse` from `hono/client`: it returns the parsed body and
 * throws when the status is not a success.
 */
export const api = hc<RestApi>(`${getBaseUrl()}/api/rest`, {
  headers: () => ({ "x-request-id": crypto.randomUUID() }),
});
