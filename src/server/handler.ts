import "./instrumentation";

// The API for places that bring their own server: `pnpm dev` (scripts/vite/dev-api.ts)
// and AWS Lambda (lambda.ts). `index.ts` is the one with a server.
export { app, app as default } from "./app";
