import "./instrumentation";

// The API for places that bring their own server: `pnpm dev` (scripts/vite/dev-api.ts)
// and serverless platforms (api/index.js, for Vercel). `index.ts` is the one with a server.
export { app, app as default } from "./app";
