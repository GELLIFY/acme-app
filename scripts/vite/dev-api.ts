import { getRequestListener } from "@hono/node-server";
import type { Hono } from "hono";
import { isRunnableDevEnvironment, type Plugin } from "vite";

/**
 * Runs the API inside the dev server: one process and one address, as in production.
 * A change to server code applies on the next request.
 */
export function devApi(): Plugin {
  return {
    name: "acme:dev-api",
    apply: "serve",
    configureServer(server) {
      const { ssr } = server.environments;
      if (!ssr || !isRunnableDevEnvironment(ssr)) {
        throw new Error("The API needs Vite's default server environment");
      }

      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith("/api/")) return next();

        // Loaded again only when a file it uses has changed
        ssr.runner
          .import<{ app: Hono }>("/src/server/handler.ts")
          .then(({ app }) => getRequestListener(app.fetch)(req, res))
          // Vite prints it, with the original file and line
          .catch(next);
      });
    },
  };
}
