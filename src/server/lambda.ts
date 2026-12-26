// First, because everything below reads the environment
import "./lambda-settings";

import { timingSafeEqual } from "node:crypto";
import { handle } from "@hono/aws-lambda";
import { Hono } from "hono";
import { app } from "./handler";
import { flushTraces } from "./instrumentation";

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

const handleRequest = handle(site);

export const handler: typeof handleRequest = async (event, context) => {
  try {
    return await handleRequest(event, context);
  } finally {
    // Lambda freezes right after the response, so traces have to leave before it
    await flushTraces();
  }
};
