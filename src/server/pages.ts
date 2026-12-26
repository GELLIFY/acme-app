import { fileURLToPath } from "node:url";
import { serveStatic } from "@hono/node-server/serve-static";
import { type Context, Hono } from "hono";
import { compress } from "hono/compress";
import { secureHeaders } from "hono/secure-headers";

// Built by Vite next to the server, see vite.config.ts
const root = fileURLToPath(new URL("../client", import.meta.url));

// infra/template.yaml repeats these, because on AWS CloudFront serves the files
const pageHeaders = secureHeaders({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    // Base UI and sonner style their elements inline
    styleSrc: ["'self'", "'unsafe-inline'"],
    // Avatars can be any https image, or one the user just picked
    imgSrc: ["'self'", "https:", "data:", "blob:"],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
    frameAncestors: ["'none'"],
  },
});

// Revalidated on every visit, so a deploy shows up at once
const noCache = (_path: string, c: Context) =>
  c.header("Cache-Control", "no-cache");

/** The files Vite built: everything that isn't `/api`. */
export const pages = new Hono()
  .use(compress())
  .use(pageHeaders)
  .use(
    "/assets/*",
    serveStatic({
      root,
      // The file names contain a hash of the content
      onFound: (_path, c) =>
        c.header("Cache-Control", "public, max-age=31536000, immutable"),
    }),
    // Not index.html: a missing script must fail, not load a page
    async (c) => c.notFound(),
  )
  .use(serveStatic({ root, onFound: noCache }))
  // Every other address is a page, and the browser picks which one
  .get("*", serveStatic({ root, path: "index.html", onFound: noCache }));
