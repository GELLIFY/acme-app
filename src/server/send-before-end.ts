/** What is being sent now, for any request. */
const sending = new Set<Promise<void>>();

/**
 * Calls `send` and waits for it, but not longer than `limit` milliseconds. Waits also for what
 * other requests are sending: they may have taken this one's telemetry with theirs.
 */
async function sendWithin(limit: number, send: () => Promise<void>) {
  // Telemetry that can't be sent must not break the response
  const own = send().catch(() => {});
  sending.add(own);
  let timer: NodeJS.Timeout | undefined;
  const end = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, limit);
  });
  await Promise.race([Promise.all(sending), end]);
  clearTimeout(timer);
  // Also when it isn't done: nobody else should wait for what is stuck
  sending.delete(own);
}

/**
 * The same response, whose last byte goes out only after `send` is done or `limit` milliseconds
 * have passed. Everything before the last part goes out at once.
 *
 * With a `content-length` the client has it all when it has that many bytes, so the part that
 * completes them waits. Without it, the end of the stream waits. `withoutBody` is for HEAD: Hono drops
 * the body later, so nothing would read it.
 */
export async function sendBeforeEnd(
  response: Response,
  limit: number,
  send: () => Promise<void>,
  { withoutBody = false } = {},
): Promise<Response> {
  if (withoutBody || !response.body) {
    await sendWithin(limit, send);
    return response;
  }

  const reader = response.body.getReader();
  const length = Number(
    response.headers.get("content-length") ?? Number.POSITIVE_INFINITY,
  );
  let passed = 0;
  let sent: Promise<void> | undefined;
  const once = () => (sent ??= sendWithin(limit, send));

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          await once();
          controller.close();
          return;
        }
        passed += value.byteLength;
        if (passed >= length) await once();
        controller.enqueue(value);
      } catch (error) {
        await once();
        controller.error(error);
      }
    },
    async cancel(reason) {
      // The client is gone, so nobody waits for this
      void once();
      await reader.cancel(reason);
    },
  });
  return new Response(body, response);
}
