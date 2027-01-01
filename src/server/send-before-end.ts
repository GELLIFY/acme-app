/**
 * Makes a function that calls `send` and waits for it, but not longer than `limit` milliseconds.
 *
 * One `send` at a time, because OpenTelemetry doesn't wait for a flush that is already running. What
 * arrives meanwhile goes with the next one, which all who came in that time share.
 */
export function createSender(send: () => Promise<void>, limit: number) {
  let current: Promise<void> | undefined;
  let next: Promise<void> | undefined;

  const start = () => {
    next = undefined;
    // Telemetry that can't be sent must not break the response
    const run = send()
      .catch(() => {})
      .finally(() => {
        if (current === run) current = undefined;
      });
    current = run;
    return run;
  };

  return async () => {
    const sent = current ? (next ??= current.then(start)) : start();
    let timer: NodeJS.Timeout | undefined;
    const end = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, limit);
    });
    await Promise.race([sent, end]);
    clearTimeout(timer);
  };
}

/**
 * The same response, whose last byte goes out only after `send` is done. Everything before the last part goes out at once.
 *
 * With a `content-length` the client has it all when it has that many bytes, so the part that
 * completes them waits. Without it, the end of the stream waits. `withoutBody` is for HEAD: Hono drops
 * the body later, so nothing would read it.
 */
export async function sendBeforeEnd(
  response: Response,
  send: () => Promise<void>,
  { withoutBody = false } = {},
): Promise<Response> {
  const length = Number(
    response.headers.get("content-length") ?? Number.POSITIVE_INFINITY,
  );
  // Here the headers are all there is
  if (withoutBody || !response.body || length === 0) {
    await send();
    return response;
  }

  const reader = response.body.getReader();
  let passed = 0;
  let sent: Promise<void> | undefined;
  const once = () => (sent ??= send());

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
