import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { devApi } from "./scripts/vite/dev-api.ts";
import { importBoundaries } from "./scripts/vite/import-boundaries.ts";

// `vite build` makes the pages, `vite build --ssr` the server. See `pnpm build`.
export default defineConfig(async ({ command, isSsrBuild }) => {
  if (command === "serve") {
    // The build needs no variables: one build runs in every environment
    await import("./src/load-env.ts");
    await import("./src/env.ts");
  }

  return {
    plugins: isSsrBuild
      ? []
      : [
          importBoundaries(),
          tanstackRouter({ autoCodeSplitting: true }),
          react(),
          babel({ presets: [reactCompilerPreset()] }),
          tailwindcss(),
          devApi(),
        ],
    resolve: { tsconfigPaths: true },
    // One file with all the server needs, so the image installs little else. pino stays out,
    // because it loads its transport by name in a worker thread.
    ssr: isSsrBuild
      ? {
          noExternal: true as const,
          external: ["pino"],
        }
      : undefined,
    server: { port: Number(process.env.PORT ?? 3000), strictPort: true },
    build: isSsrBuild
      ? {
          outDir: "dist/server",
          // No source maps: the code isn't minified, and they would double the memory
          copyPublicDir: false,
          rolldownOptions: {
            input: [
              "src/server/index.ts",
              "src/server/handler.ts",
              "src/server/migrate.ts",
            ],
          },
        }
      : { outDir: "dist/client" },
  };
});
