import type { ArtworkOperation, ArtworkOperationResult } from "./artwork-operations";
import ArtworkWorker from "./artwork-worker?worker";

let worker: Worker | null = null;
let unavailable = false;
let sequence = 0;
type WorkerResult = ArtworkOperationResult | undefined;
const pending = new Map<number, (result: WorkerResult) => void>();

function disableWorker(current: Worker | null) {
  if (worker !== current) return;
  unavailable = true;
  worker?.terminate();
  worker = null;
  for (const resolve of pending.values()) resolve(undefined);
  pending.clear();
}

export function artworkOperation(
  operation: ArtworkOperation,
  signal?: AbortSignal,
): Promise<WorkerResult> {
  if (signal?.aborted || unavailable) {
    if (operation.kind === "pixels") operation.bitmap.close();
    return Promise.resolve(unavailable ? undefined : null);
  }
  try {
    if (!worker) {
      const current = new ArtworkWorker();
      worker = current;
      current.onmessage = ({ data }) => {
        const resolve = pending.get(data.id);
        pending.delete(data.id);
        if (resolve) resolve(data.result);
        else data.result?.close?.();
      };
      current.onerror = current.onmessageerror = () => disableWorker(current);
    }
    const current = worker;
    const id = ++sequence;
    return new Promise((resolve) => {
      const abort = () => {
        try {
          current.postMessage({ id });
        } catch {
          // A failed worker already resolves its pending jobs through onerror.
        }
      };
      pending.set(id, (result) => {
        signal?.removeEventListener("abort", abort);
        resolve(result);
      });
      try {
        current.postMessage(
          { id, operation },
          operation.kind === "pixels" ? [operation.bitmap] : [],
        );
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
      } catch {
        pending.delete(id);
        if (operation.kind === "pixels") operation.bitmap.close();
        resolve(undefined);
        disableWorker(current);
      }
    });
  } catch {
    disableWorker(worker);
    if (operation.kind === "pixels") operation.bitmap.close();
    return Promise.resolve(undefined);
  }
}
