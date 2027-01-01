import { expect, it } from "bun:test";
import { createSender, sendBeforeEnd } from "./send-before-end";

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
    await sendBeforeEnd(new Response(stream), send),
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
  const { seen, done } = follow(await sendBeforeEnd(response, send));

  await tick();
  expect(seen).toMatchObject({ text: "one ", ended: false });
  finish();
  await done;
  expect(seen).toMatchObject({ text: "one two", ended: true });
  expect(calls()).toBe(1);
});

it.each([
  ["without a body", new Response(null, { status: 204 }), false],
  [
    "with an empty body",
    new Response(new ReadableStream(), { headers: { "content-length": "0" } }),
    false,
  ],
  ["to HEAD", new Response("never read"), true],
])("holds a response %s", async (_, response, withoutBody) => {
  const { send, finish } = controlled();
  let arrived = false;
  const held = sendBeforeEnd(response, send, { withoutBody }).then((same) => {
    arrived = true;
    return same;
  });

  await tick();
  expect(arrived).toBe(false);
  finish();
  expect(await held).toBe(response);
});

it("stops waiting at the limit, and doesn't mind a send that fails", async () => {
  const start = performance.now();
  await createSender(() => new Promise<void>(() => {}), 50)();
  expect(performance.now() - start).toBeGreaterThanOrEqual(45);
  expect(performance.now() - start).toBeLessThan(1000);

  await createSender(() => Promise.reject(new Error("no collector")), 5000)();
});

it("sends again for those who come while it sends, once for all of them", async () => {
  const sends: (() => void)[] = [];
  const wait = createSender(
    () => new Promise<void>((resolve) => sends.push(resolve)),
    5000,
  );
  const ended: string[] = [];
  const request = (name: string) => wait().then(() => ended.push(name));

  const all = [request("first"), request("second"), request("third")];
  await tick();
  expect(sends).toHaveLength(1);
  sends[0]?.();
  await tick();
  expect(ended).toEqual(["first"]);
  expect(sends).toHaveLength(2);
  sends[1]?.();
  await Promise.all(all);

  const last = request("last");
  expect(sends).toHaveLength(3);
  sends[2]?.();
  await last;
});

it("sends also when the body fails, and passes the error on", async () => {
  const { send, finish, calls } = controlled();
  const stream = new ReadableStream<Uint8Array>({
    pull() {
      throw new Error("broken body");
    },
  });
  const { seen, done } = follow(
    await sendBeforeEnd(new Response(stream), send),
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
  const held = await sendBeforeEnd(new Response(stream), send);
  await held.body?.cancel("gone");
  expect(cancelled).toBe("gone");
  expect(calls()).toBe(1);
});
