import { expect, it } from "bun:test";
import { sendBeforeEnd } from "./send-before-end";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A `send` that ends only when told to. */
function controlled() {
  const { promise, resolve } = Promise.withResolvers<void>();
  let calls = 0;
  const send = () => {
    calls++;
    return promise;
  };
  return { send, finish: resolve, calls: () => calls };
}

/** Reads a response and notes what has arrived. */
function follow(response: Response) {
  const seen = { text: "", ended: false, error: undefined as unknown };
  const decoder = new TextDecoder();
  const done = (async () => {
    try {
      for await (const part of response.body ?? []) {
        seen.text += decoder.decode(part, { stream: true });
      }
      seen.ended = true;
    } catch (error) {
      seen.error = error;
    }
  })();
  return { seen, done };
}

it("lets a stream through as it comes, and holds only its end", async () => {
  const { send, finish, calls } = controlled();
  let source: ReadableStreamDefaultController<Uint8Array> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      source = controller;
    },
  });
  const { seen, done } = follow(
    await sendBeforeEnd(new Response(stream), 5000, send),
  );

  source?.enqueue(new TextEncoder().encode("one "));
  await tick();
  expect(seen.text).toBe("one ");
  source?.enqueue(new TextEncoder().encode("two"));
  await tick();
  expect(seen.text).toBe("one two");
  // Not before the stream ends, because its last part can make telemetry too
  expect(calls()).toBe(0);

  source?.close();
  await tick();
  expect(calls()).toBe(1);
  expect(seen.ended).toBe(false);

  finish();
  await done;
  expect(seen).toMatchObject({ text: "one two", ended: true });
  expect(calls()).toBe(1);
});

it("holds the part that completes the content-length", async () => {
  const { send, finish, calls } = controlled();
  const parts = ["one ", "two"].map((text) => new TextEncoder().encode(text));
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
  const response = new Response(stream, {
    headers: { "content-length": "7" },
  });
  const { seen, done } = follow(await sendBeforeEnd(response, 5000, send));

  await tick();
  expect(seen).toMatchObject({ text: "one ", ended: false });
  finish();
  await done;
  expect(seen).toMatchObject({ text: "one two", ended: true });
  expect(calls()).toBe(1);
});

it.each([
  ["without a body", new Response(null, { status: 204 }), false],
  ["to HEAD", new Response("never read"), true],
])("holds a response %s", async (_, response, withoutBody) => {
  const { send, finish } = controlled();
  let arrived = false;
  const held = sendBeforeEnd(response, 5000, send, { withoutBody }).then(
    (same) => {
      arrived = true;
      return same;
    },
  );

  await tick();
  expect(arrived).toBe(false);
  finish();
  expect(await held).toBe(response);
});

it("stops waiting at the limit, and doesn't mind a send that fails", async () => {
  const never = () => new Promise<void>(() => {});
  const start = performance.now();
  const slow = await sendBeforeEnd(new Response("text"), 50, never);
  expect(await slow.text()).toBe("text");
  expect(performance.now() - start).toBeGreaterThanOrEqual(45);
  expect(performance.now() - start).toBeLessThan(1000);

  const fails = () => Promise.reject(new Error("no collector"));
  const broken = await sendBeforeEnd(new Response("text"), 50, fails);
  expect(await broken.text()).toBe("text");
});

it("waits for what another request is sending", async () => {
  const other = controlled();
  const first = follow(
    await sendBeforeEnd(new Response("first"), 5000, other.send),
  );
  await tick();
  // Has nothing left to send: the other one took it
  const second = follow(
    await sendBeforeEnd(new Response("second"), 5000, async () => {}),
  );
  await tick();
  expect(second.seen.ended).toBe(false);
  other.finish();
  await Promise.all([first.done, second.done]);
  expect(second.seen.ended).toBe(true);
});

it("sends also when the body fails, and passes the error on", async () => {
  const { send, finish, calls } = controlled();
  const stream = new ReadableStream<Uint8Array>({
    pull() {
      throw new Error("broken body");
    },
  });
  const { seen, done } = follow(
    await sendBeforeEnd(new Response(stream), 5000, send),
  );
  await tick();
  expect(calls()).toBe(1);
  expect(seen.error).toBeUndefined();
  finish();
  await done;
  expect(seen.error).toMatchObject({ message: "broken body" });
});

it("sends and stops reading when the client goes away", async () => {
  const { send, calls } = controlled();
  let cancelled: unknown;
  const stream = new ReadableStream<Uint8Array>({
    cancel(reason) {
      cancelled = reason;
    },
  });
  const held = await sendBeforeEnd(new Response(stream), 5000, send);
  await held.body?.cancel("gone");
  expect(cancelled).toBe("gone");
  expect(calls()).toBe(1);
});
