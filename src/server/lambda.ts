// First, because everything below reads the environment
import "./lambda-settings";

import { timingSafeEqual } from "node:crypto";
import { streamHandle } from "@hono/aws-lambda";
import { Hono } from "hono";
import { app } from "./handler";
import { flushTelemetry } from "./instrumentation";

const secret = Buffer.from(process.env.ORIGIN_SECRET ?? "");

/** The API for AWS Lambda. CloudFront serves the pages, see infra/template.yaml. */
const site = new Hono()
  .use(async (c, next) => {
    // The function's own address is public, and only CloudFront knows the secret
    const sent = Buffer.from(c.req.header("x-origin-secret") ?? "");
    if (
      secret.length === 0 ||
      sent.length !== secret.length ||
      !timingSafeEqual(sent, secret)
    ) {
      return c.json({ message: "Forbidden" }, 403);
    }

    // Better Auth limits sign-in attempts by this address
    const viewer = c.req.header("x-viewer-ip");
    if (viewer) c.req.raw.headers.set("x-forwarded-for", viewer);

    await next();
    // The deploy waits until it sees its own release here
    c.header("x-release", process.env.RELEASE ?? "");
  })
  .route("/", app);

const respond = streamHandle(site);

type Handler = typeof respond;
// Lambda puts this in every Node.js function
declare const awslambda: { streamifyResponse(handler: Handler): Handler };

/**
 * The function's address must be in the mode RESPONSE_STREAM. There the visitor has the whole
 * response when the stream ends, and only then does this send the telemetry. It has to happen
 * before the handler returns, because Lambda freezes the app right after.
 */
export const handler = awslambda.streamifyResponse(
  async (event, stream, context) => {
    try {
      await respond(event, stream, context);
    } finally {
      await flushTelemetry();
    }
  },
);
