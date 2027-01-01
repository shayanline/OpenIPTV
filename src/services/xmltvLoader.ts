import type { XmltvSource } from "../types";
import { networkUrl } from "./android";
import type { XmltvRequest, XmltvResult } from "./xmltv";
import XmltvWorker from "./xmltv-worker?worker";

const FEED_TIMEOUT_MS = 20_000;

export function loadXmltvIndex(
  source: XmltvSource,
  signal: AbortSignal,
  preferredKeys: readonly string[] = [],
): Promise<XmltvResult> {
  return new Promise((resolve, reject) => {
    const unavailable = () => new Error("Playlist guide is unavailable");
    if (signal.aborted) {
      reject(unavailable());
      return;
    }
    const worker = new XmltvWorker();
    const finish = (index: XmltvResult | null) => {
      worker.terminate();
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
      if (index === null) reject(unavailable());
      else resolve(index);
    };
    const fail = () => finish(null);
    const timer = setTimeout(fail, source.urls.length * FEED_TIMEOUT_MS + 5_000);
    signal.addEventListener("abort", fail, { once: true });
    worker.onmessage = ({ data }: MessageEvent<XmltvResult | null>) => finish(data);
    worker.onerror = worker.onmessageerror = fail;
    try {
      worker.postMessage({
        urls: source.urls.map(networkUrl),
        channels: Array.from(source.channels.values()),
        preferredKeys,
        now: Math.floor(Date.now() / 1000),
        feedTimeoutMs: FEED_TIMEOUT_MS,
      } satisfies XmltvRequest);
    } catch {
      fail();
    }
  });
}
