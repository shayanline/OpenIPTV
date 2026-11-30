import { beforeEach, expect, test, vi } from "vitest";
import type { ArtworkOperationResult } from "../src/services/artwork-operations";

const construct = vi.hoisted(() => vi.fn());
vi.mock("../src/services/artwork-worker?worker", () => ({ default: construct }));

const decode = {
  kind: "decode" as const,
  blob: new Blob(["poster"]),
  width: 192,
  height: 288,
  fit: false,
};

function fakeWorker() {
  const worker = {
    postMessage: vi.fn(),
    terminate: vi.fn(),
    onmessage: null as ((event: MessageEvent) => void) | null,
    onerror: null as (() => void) | null,
    onmessageerror: null as (() => void) | null,
  };
  // biome-ignore lint/complexity/useArrowFunction: The worker mock is called with new.
  construct.mockImplementation(function () {
    return worker;
  });
  return {
    worker,
    reply(id: number, result: ArtworkOperationResult) {
      worker.onmessage?.({ data: { id, result } } as MessageEvent);
    },
  };
}

beforeEach(() => {
  vi.resetModules();
  construct.mockReset();
});

test("worker cancellation retains ownership until the decoder acknowledges it", async () => {
  const { worker, reply } = fakeWorker();
  const { artworkOperation } = await import("../src/services/artwork-worker-client");
  const controller = new AbortController();
  const finished = vi.fn();
  const job = artworkOperation(decode, controller.signal).then(finished);
  const { id, operation } = worker.postMessage.mock.calls[0][0];
  expect(operation).toEqual(decode);
  controller.abort();
  await Promise.resolve();
  expect(worker.postMessage).toHaveBeenLastCalledWith({ id });
  expect(finished).not.toHaveBeenCalled();
  reply(id, null);
  await job;
  expect(finished).toHaveBeenCalledWith(null);
});

test.each(["onerror", "onmessageerror"] as const)(
  "%s releases every pending decoder and prevents repeated worker creation",
  async (event) => {
    const { worker, reply } = fakeWorker();
    const { artworkOperation } = await import("../src/services/artwork-worker-client");
    const first = artworkOperation(decode);
    const second = artworkOperation(decode);
    const firstId = worker.postMessage.mock.calls[0][0].id;
    worker[event]?.();
    expect(await Promise.all([first, second])).toEqual([undefined, undefined]);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(await artworkOperation(decode)).toBeUndefined();
    expect(construct).toHaveBeenCalledTimes(1);
    const close = vi.fn();
    reply(firstId, { close } as unknown as ImageBitmap);
    expect(close).toHaveBeenCalledTimes(1);
  },
);

test("a worker creation failure stays on the fallback path for the session", async () => {
  // biome-ignore lint/complexity/useArrowFunction: The worker mock is called with new.
  construct.mockImplementation(function () {
    throw new Error("Worker unavailable");
  });
  const { artworkOperation } = await import("../src/services/artwork-worker-client");
  expect(await artworkOperation(decode)).toBeUndefined();
  expect(await artworkOperation(decode)).toBeUndefined();
  expect(construct).toHaveBeenCalledTimes(1);
});

test("an undeliverable request releases pending jobs and closes its palette clone", async () => {
  const { worker } = fakeWorker();
  const { artworkOperation } = await import("../src/services/artwork-worker-client");
  const first = artworkOperation(decode);
  worker.postMessage.mockImplementationOnce(() => {
    throw new Error("Cannot clone");
  });
  const close = vi.fn();
  const bitmap = { close } as unknown as ImageBitmap;
  expect(await artworkOperation({ kind: "pixels", bitmap })).toBeUndefined();
  expect(await first).toBeUndefined();
  expect(close).toHaveBeenCalledTimes(1);
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  expect(await artworkOperation(decode)).toBeUndefined();
  expect(construct).toHaveBeenCalledTimes(1);
});
