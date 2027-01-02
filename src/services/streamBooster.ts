/**
 * Fetching a film faster than one long request is given it, for the set's own player.
 *
 * WHY THIS EXISTS
 * Some providers pace each request at a multiple of the file's average bitrate, after an opening
 * burst at full speed. That is enough for most of a film and too little for its densest scenes.
 * Measured on a 2024 set with one episode: about 20MB arrived at 50Mbps, then the same request
 * settled at 11Mbps, while the picture needed 20Mbps for over a minute. Both of the set's players
 * ran dry there, and neither can be told to ask again.
 *
 * So public/wasm/stream-socket.worker.js fetches the film, notices the pace falling, and asks again
 * from the byte it had reached. The player reads from a loopback address the worker serves.
 *
 * NOTHING IN THE PATH MAY RUN ON THIS PAGE. The set's `<video>` blocks the page while it seeks
 * before its first frame, measured at 31 seconds, and waits for bytes the whole time. When the page
 * was the one fetching them, the two waited for each other and no resumed film opened.
 *
 * Anything unexpected before playback starts answers null, and the player uses the provider's own
 * address as it always did.
 */
const READY_MS = 6000;
/** Longer than the worker allows the provider, so it is the worker that normally answers. */
const OPEN_MS = 8000;
/** An address opened this often without playing is left alone. */
const DISTRUST_OPENS = 2;
/** Seconds of ordinary progress that count as playing. A jump, or a frozen page, is not progress. */
const PLAYED_STEPS = 5;

const TYPES: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
};

let worker: Worker | null = null;
let listening: Promise<number> | null = null;
let port = 0;
let why = "";
let opening = 0;
let answer: ((path: string | null) => void) | null = null;
let watching: ReturnType<typeof setInterval> | undefined;
const unproven = new Map<string, number>();

const extensionOf = (url: string): string => {
  try {
    return /\.([a-z0-9]+)$/i.exec(new URL(url).pathname)?.[1].toLowerCase() ?? "";
  } catch {
    return "";
  }
};

/** The worker resolves names itself, because only the page can ask the set which server to use. */
const nameserver = (): string => {
  try {
    return window.webapis?.network?.getDns?.() ?? "";
  } catch {
    return "";
  }
};

/** Start the loopback socket once, and keep it. A set without the bindings is asked only once. */
function listen(): Promise<number> {
  listening ??= new Promise<number>((resolve) => {
    const give = (reason: string) => {
      clearTimeout(timer);
      why = reason;
      port = 0;
      worker?.terminate();
      worker = null;
      answer?.(null);
      resolve(0);
    };
    const timer = setTimeout(() => give("the socket did not answer in time"), READY_MS);
    try {
      worker = new Worker("./wasm/stream-socket.worker.js");
    } catch (error) {
      give(String(error));
      return;
    }
    worker.onerror = (event) => give(event.message || "the worker failed");
    worker.onmessage = ({ data }) => {
      if (data.type === "listening") {
        clearTimeout(timer);
        port = data.port;
        resolve(port);
      } else if (data.type === "error") give(String(data.reason));
      else if (data.type === "opened" && data.id === opening) answer?.(data.path);
    };
    worker.postMessage({ type: "start" });
  });
  return listening;
}

/** Whether this address is worth trying, answered at once so other films are not held up. */
export function canBoost(url: string): boolean {
  return (
    !!window.webapis?.avplay &&
    typeof Worker === "function" &&
    /^https?:/i.test(url) &&
    extensionOf(url) in TYPES &&
    !why &&
    (unproven.get(url) ?? 0) < DISTRUST_OPENS
  );
}

/**
 * A loopback address for this film, or null when the player should use the original.
 *
 * `position` is how the film earns the next opening: one that is served and never plays must not
 * keep the viewer from the original address.
 */
export async function openBoost(
  url: string,
  position: () => number | null,
): Promise<string | null> {
  closeBoost();
  const mine = opening;
  if (!canBoost(url)) return null;
  if (!(await listen()) || mine !== opening) return null;

  const extension = extensionOf(url);
  const path = await new Promise<string | null>((resolve) => {
    const timer = setTimeout(() => answer?.(null), OPEN_MS);
    answer = (given) => {
      clearTimeout(timer);
      answer = null;
      resolve(given);
    };
    worker?.postMessage({
      type: "open",
      id: mine,
      url,
      extension,
      mime: TYPES[extension],
      nameserver: nameserver(),
    });
  });
  if (mine !== opening) return null;
  if (!path) {
    // A late success would hold the account's only connection while the player asks for it directly.
    worker?.postMessage({ type: "close" });
    return null;
  }

  unproven.set(url, (unproven.get(url) ?? 0) + 1);
  let last = position();
  let steps = 0;
  watching = setInterval(() => {
    const now = position();
    const step = now === null || last === null ? 0 : now - last;
    last = now;
    steps = step > 0.3 && step < 3 ? steps + 1 : 0;
    if (steps < PLAYED_STEPS) return;
    clearInterval(watching);
    unproven.delete(url);
  }, 1000);
  return `http://127.0.0.1:${port}${path}`;
}

/** Let go of the film. The socket stays, because binding it again is the slow part. */
export function closeBoost(): void {
  opening += 1;
  clearInterval(watching);
  answer?.(null);
  worker?.postMessage({ type: "close" });
}
