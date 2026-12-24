import { OpenAPIHono } from "@hono/zod-openapi";

import type { Context } from "@/server/api/rest/init";
import { routers } from "@/server/api/rest/init";

const app = new OpenAPIHono<Context>().basePath("/api/rest");

app.route("/", routers);

const handler = (request: Request) => app.fetch(request);

export const GET = handler;
export const POST = handler;
export const DELETE = handler;
export const PATCH = handler;
export const PUT = handler;
