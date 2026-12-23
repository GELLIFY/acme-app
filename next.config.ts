import type { NextConfig } from "next";
import "./src/env";

const nextConfig: NextConfig = {
  // Recommended: this will reduce output
  // Docker image size by 80%+
  output: "standalone",
  serverExternalPackages: [
    "pino",
    "pino-pretty",
    "pino-opentelemetry-transport",
  ],
  // pino loads its transports inside a worker thread, which file tracing can't
  // follow. Without this the standalone server crashes on the first log line.
  outputFileTracingIncludes: {
    "/*": ["./node_modules/.pnpm/real-require@*/node_modules/real-require/**"],
  },
  // Source maps in build workers make Node report virtual caller paths
  // (e.g. "turbopack:///..."), which pino needs to be real files to resolve
  // its transports by name. This only affects `next build`, not the runtime.
  enablePrerenderSourceMaps: false,
  transpilePackages: ["@t3-oss/env-nextjs", "@t3-oss/env-core"],
  // Optional: bring your own cache handler
  // cacheHandler: path.resolve('./cache-handler.mjs'),
  // cacheMaxMemorySize: 0, // Disable default in-memory caching
  images: {
    // Optional: use a different optimization service
    // loader: 'custom',
    // loaderFile: './image-loader.ts',
    //
    // We're defaulting to optimizing images with
    // Sharp, which is built-into `next start`
    remotePatterns: [
      {
        protocol: "https",
        hostname: "**",
      },
    ],
  },

  /** We already do linting and typechecking as separate tasks in CI */
  typescript: { ignoreBuildErrors: true },
  // Nginx will do gzip compression. We disable
  // compression here so we can prevent buffering
  // streaming responses
  // compress: false,
  // Optional: override the default (1 year) `stale-while-revalidate`
  // header time for static pages
  // swrDelta: 3600 // seconds
  reactCompiler: true,
  typedRoutes: true,
};

export default nextConfig;
