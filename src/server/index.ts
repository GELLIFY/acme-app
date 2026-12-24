import "./instrumentation";

import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { app } from "./app";
import { db } from "./db";
import { pages } from "./pages";

const server = serve(
  {
    fetch: new Hono().route("/", app).route("/", pages).fetch,
    port: Number(process.env.PORT ?? 3000),
  },
  ({ port }) => console.log(`Ready on port ${port}`),
);

// Finish the requests in progress when the platform stops the container
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(() => {
      void db.$client.end().finally(() => process.exit(0));
    });
  });
}
