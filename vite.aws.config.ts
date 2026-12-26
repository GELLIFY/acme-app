import { defineConfig } from "vite";

// The API as one file for AWS Lambda, made by `pnpm build:aws`. pino goes in too: on Lambda it
// writes to stdout, so it doesn't need the transport that keeps it out of the normal build.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  ssr: { noExternal: true },
  build: {
    outDir: "dist/lambda",
    copyPublicDir: false,
    ssr: true,
    rolldownOptions: {
      input: "src/server/lambda.ts",
      output: {
        entryFileNames: "index.mjs",
        chunkFileNames: "[name]-[hash].mjs",
      },
    },
  },
});
