import { type Span, trace } from "@opentelemetry/api";
import { initTRPC } from "@trpc/server";
import type { createTRPCContext } from "../init";

export function otelPlugin() {
  // When creating a plugin for tRPC, you use the same API as creating any other tRPC-app
  // this is the plugin's root `t`-object
  const t = initTRPC.context<typeof createTRPCContext>().create();

  return {
    // you can also add `.input()` if you want your plugin to do input validation
    pluginProc: t.procedure.use(async (opts) => {
      const tracer = trace.getTracer("trpc");
      return tracer.startActiveSpan(`TRPC ${opts.type}`, async (span: Span) => {
        const result = await opts.next();

        const meta = { path: opts.path, type: opts.type, ok: result.ok };
        span.setAttributes(meta);
        span.end();
        return result;
      });
    }),
  };
}
