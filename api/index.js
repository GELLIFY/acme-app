// Vercel's entry for the API. The code comes from `pnpm build`, vercel.json does the rest.
// Not deploying to Vercel? Delete this folder and vercel.json, nothing else uses them.
export { default } from "../dist/server/handler.js";

// Never called. pino loads its transport by name in a worker thread, and this makes
// Vercel include it in the upload.
export const include = () => import("pino-opentelemetry-transport");
