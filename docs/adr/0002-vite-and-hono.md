---
status: proposed
---

# Vite and Hono instead of Next.js and tRPC

We want a stack that is easier to work with and not tied to one framework or cloud. Almost every
page here is behind a login and drawn in the browser, so Next.js's server rendering gave us little.

- **Pages:** a Vite app with TanStack Router. The server sends files, not rendered pages.
- **API:** one Hono app on standard `fetch`, so it runs on Node, in a container or as a
  serverless function. The browser calls the same REST API as everyone else, with its types, which
  replaces tRPC.
- **Boundaries:** lint and the build stop server code from reaching the browser. Next.js did this
  only for files marked `server-only`.

## Consequences

- The first visit shows the page only after the scripts load, and search engines see less. A public
  website that lives on search traffic needs another setup, such as Astro or TanStack Start.
- Pages decide what to show from the session in the browser, so they can't protect data. Only the
  API can, and every route there checks the login.
- Next.js's image resizing is gone. Images are shown as they were uploaded.
- We choose and update the parts ourselves: router, server and translations no longer come from
  one framework.
