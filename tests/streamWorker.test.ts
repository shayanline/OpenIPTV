import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const URL_ = "http://provider.test/series/a/b/5.mp4";
const TOTAL = 400_000_000;
const SOURCE = readFileSync(join(process.cwd(), "public/wasm/stream-socket.worker.js"), "utf8");

interface Asked {
  start: number;
  signal: AbortSignal;
  push: (bytes: number) => void;
}
interface Socket {
  incoming: string;
  head: string;
  taken: number;
  body: number[];
  closed: boolean;
}

let asked: Asked[];
let status: number;
let messages: { type: string; path?: string | null; reason?: string }[];
let sockets: Socket[];
let waiting: number[];
/** Whether the player is taking bytes. */
let reading: boolean;
/** What each socket opened towards the network has been sent, and has to say. */
let remotes: { to: string; request: string; incoming: Uint8Array[]; closed: boolean }[];
let respond: (remote: (typeof remotes)[number]) => void;
/** Whether the browser opens nothing, as while the player looks for its place. */
let frozen: boolean;
let scope: { onmessage: (event: { data: unknown }) => void };

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const send = (data: unknown) => scope.onmessage({ data });

/** A provider whose every byte is handed over by the test. */
async function provider(url: unknown, init?: RequestInit) {
  if (!init) return { arrayBuffer: async () => new ArrayBuffer(0) };
  const start = Number(/bytes=(\d+)-/.exec((init.headers as { Range: string }).Range)?.[1]);
  let out!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      out = controller;
    },
  });
  const signal = init.signal as AbortSignal;
  signal.addEventListener("abort", () => {
    try {
      out.error(new Error("aborted"));
    } catch {
      /* already finished */
    }
  });
  expect(url).toBe(URL_);
  asked.push({ start, signal, push: (bytes) => out.enqueue(new Uint8Array(bytes)) });
  return {
    status,
    body,
    headers: new Headers({
      "content-range": `bytes ${start}-${TOTAL - 1}/${TOTAL}`,
      "content-type": "video/mp4",
    }),
  };
}

/** The worker as it ships, over a module that keeps its sockets in this file. */
async function launch(bindings = true) {
  const memory = { buffer: new ArrayBuffer(16384) };
  const bytes = new Uint8Array(memory.buffer);
  const module = {
    _initialize() {},
    memory,
    exchange_buffer: () => 0,
    start_server: (port: number) => port,
    stop_server() {},
    accept_client: () => waiting.shift() ?? -1,
    connect_to: (kind: number, packed: number, port: number) => {
      const to = `${kind}:${[0, 8, 16, 24].map((by) => (packed >>> by) & 255).join(".")}:${port}`;
      return 999 + remotes.push({ to, request: "", incoming: [], closed: false });
    },
    close_client: (id: number) => {
      if (id >= 1000) {
        remotes[id - 1000].closed = true;
        return;
      }
      sockets[id].closed = true;
    },
    receive_from: (id: number) => {
      if (id >= 1000) {
        const waiting = remotes[id - 1000].incoming;
        const next = waiting.shift();
        if (!next) return 0;
        bytes.set(next.subarray(0, 16384));
        if (next.length > 16384) waiting.unshift(next.subarray(16384));
        return Math.min(next.length, 16384);
      }
      const text = sockets[id].incoming;
      sockets[id].incoming = "";
      for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
      return text.length;
    },
    send_to: (id: number, length: number) => {
      if (id >= 1000) {
        const remote = remotes[id - 1000];
        remote.request += String.fromCharCode(...bytes.subarray(0, length));
        respond(remote);
        return length;
      }
      if (!reading) return 0;
      const socket = sockets[id];
      if (!socket.head) socket.head = new TextDecoder().decode(bytes.subarray(0, length));
      else {
        socket.taken += length;
        socket.body.push(...bytes.subarray(0, Math.min(length, 400)));
      }
      return length;
    },
  };
  const host = new Proxy({}, { get: () => () => 0 });
  const self = {
    location: { href: "file:///wasm/stream-socket.worker.js" },
    postMessage: (message: (typeof messages)[number]) => {
      messages.push(message);
    },
    onmessage: (_event: { data: unknown }) => {},
  };
  scope = self;
  /** The second worker. Its calls wait for as long as the browser is stuck. */
  class Dialer {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    postMessage(asked: { id: number; kind: number; address: number; port: number }) {
      const connect = () => {
        if (frozen) {
          setTimeout(connect, 10);
          return;
        }
        const socket = module.connect_to(asked.kind, asked.address, asked.port);
        this.onmessage?.({ data: { type: "dialed", id: asked.id, socket } });
      };
      queueMicrotask(connect);
    }
  }
  vm.runInNewContext(SOURCE, {
    self,
    tizentvwasm: bindings ? { SocketsHostBindings: host } : undefined,
    WebAssembly: { instantiate: async () => ({ instance: { exports: module } }) },
    fetch: provider,
    Worker: Dialer,
    setTimeout,
    clearTimeout,
    performance,
    AbortController,
    URL,
    Uint8Array,
    navigator: { userAgent: "TV" },
  });
  send({ type: "start" });
  await pass(50);
}

async function open(url = URL_, nameserver = ""): Promise<string> {
  send({ type: "open", id: 1, nameserver, url, extension: "mkv", mime: "video/x-matroska" });
  await pass(1);
  return messages.at(-1)?.path as string;
}

async function connect(path: string, range = "bytes=0-"): Promise<Socket> {
  const incoming = `GET ${path} HTTP/1.1\r\nHost: x\r\nRange: ${range}\r\n\r\n`;
  const socket = { incoming, head: "", taken: 0, body: [], closed: false };
  waiting.push(sockets.push(socket) - 1);
  await pass(40);
  return socket;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  asked = [];
  messages = [];
  sockets = [];
  waiting = [];
  status = 206;
  reading = true;
  remotes = [];
  respond = () => {};
  frozen = false;
});
afterEach(() => vi.useRealTimers());

describe("stream worker", () => {
  test("says so when the television has no socket bindings", async () => {
    await launch(false);
    expect(messages[0]).toMatchObject({
      type: "error",
      reason: expect.stringContaining("bindings"),
    });
  });

  test("turns down a provider that does not answer ranges, and lets go of it", async () => {
    await launch();
    status = 200;
    expect(await open()).toBeNull();
    expect(asked[0].signal.aborted).toBe(true);
  });

  test("answers the first request from the one that proved the address", async () => {
    await launch();
    const player = await connect(await open());
    asked[0].push(1000);
    await pass(10);
    expect(asked).toHaveLength(1);
    expect(player.head).toContain(`Content-Range: bytes 0-${TOTAL - 1}/${TOTAL}`);
    expect(player.taken).toBe(1000);
  });

  test("asks again from the same byte when the opening burst is over", async () => {
    await launch();
    await connect(await open());
    let sent = 0;
    for (const bytes of [3_000_000, 3_000_000, 600_000, 600_000, 600_000]) {
      await pass(500);
      asked[0].push(bytes);
      sent += bytes;
      await pass(1);
    }
    await pass(100);
    expect(messages.filter((message) => message.type === "renewed")).toHaveLength(1);
    expect(asked[0].signal.aborted).toBe(true);
    expect(asked[1].start).toBe(sent);
  });

  test("keeps one request on a steady provider", async () => {
    await launch();
    await connect(await open());
    for (let i = 0; i < 20; i += 1) {
      await pass(500);
      asked[0].push(600_000);
      await pass(1);
    }
    expect(asked).toHaveLength(1);
  });

  test("closes the previous request before following the player elsewhere", async () => {
    await launch();
    const path = await open();
    const first = await connect(path);
    await connect(path, "bytes=300000000-");
    expect(asked[0].signal.aborted).toBe(true);
    expect(first.closed).toBe(true);
    await pass(60);
    expect(asked[1].start).toBe(300_000_000);
  });

  test("stops fetching with enough in hand and resumes as the player catches up", async () => {
    await launch();
    await connect(await open());
    reading = false;
    asked[0].push(49_000_000);
    await pass(10_000);
    expect(asked[0].signal.aborted).toBe(true);
    expect(asked).toHaveLength(1);
    reading = true;
    await pass(400);
    expect(asked[1].start).toBe(49_000_000);
  });

  test("ends the connection after repeated refusals", async () => {
    await launch();
    const path = await open();
    status = 403;
    const player = await connect(path, "bytes=1000-");
    await pass(30_000);
    expect(asked).toHaveLength(10);
    expect(player.closed).toBe(true);
  });

  test("lets go of the provider and the player when the film is closed", async () => {
    await launch();
    const path = await open();
    const player = await connect(path);
    send({ type: "close" });
    expect(asked[0].signal.aborted).toBe(true);
    expect(player.closed).toBe(true);
    expect((await connect(path)).head).toContain("404");
  });

  const text = (value: string) => Uint8Array.from(value, (letter) => letter.charCodeAt(0));
  const box = (name: string, ...inside: Uint8Array[]): Uint8Array => {
    const size = 8 + inside.reduce((sum, part) => sum + part.length, 0);
    const bytes = new Uint8Array(size);
    new DataView(bytes.buffer).setUint32(0, size);
    bytes.set(text(name), 4);
    let at = 8;
    for (const part of inside) {
      bytes.set(part, at);
      at += part.length;
    }
    return bytes;
  };
  const film = (track: string) => {
    const description = box("stsd", new Uint8Array(8), box(track, new Uint8Array(20)));
    const trak = box("trak", box("mdia", box("minf", box("stbl", description))));
    return new Uint8Array([
      ...box("ftyp", new Uint8Array(4)),
      ...box("moov", trak, box("pssh", new Uint8Array(12))),
      ...box("mdat", new Uint8Array(40)),
    ]);
  };
  const answer = (remote: (typeof remotes)[number], body: Uint8Array) => {
    const start = Number(/bytes=(\d+)-/.exec(remote.request)?.[1]);
    remote.incoming.push(
      text(
        `HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\n` +
          `Content-Range: bytes ${start}-${TOTAL - 1}/${TOTAL}\r\n\r\n`,
      ),
      body,
    );
  };
  const openSocket = async (body: Uint8Array, url = "http://10.0.0.1:81/a.mp4", dns = "") => {
    const earlier = respond;
    respond = (remote) => {
      earlier(remote);
      if (!remote.incoming.length) answer(remote, body);
    };
    send({ type: "open", id: 1, nameserver: dns, url, extension: "mp4", mime: "video/mp4" });
    await pass(100);
    return messages.at(-1)?.path as string;
  };

  test("hides the protection header an unprotected film kept, and no other", async () => {
    await launch();
    for (const [track, shown] of [
      ["avc1", "free"],
      ["encv", "pssh"],
    ]) {
      const bytes = film(track);
      const player = await connect(await openSocket(bytes));
      const at = bytes.length - 48 - 20 + 4;
      expect(player.taken).toBe(bytes.length);
      expect(String.fromCharCode(...player.body.slice(at, at + 4))).toBe(shown);
      send({ type: "close" });
      respond = () => {};
    }
  });

  test("follows the player while the browser is stuck, on a connection made earlier", async () => {
    await launch();
    const path = await openSocket(film("avc1"));
    expect(remotes).toHaveLength(3);
    frozen = true;
    const player = await connect(path, "bytes=5000-");
    await pass(200);
    expect(player.taken).toBeGreaterThan(0);
    expect(remotes).toHaveLength(3);
    frozen = false;
    await pass(600);
    expect(remotes.filter((remote) => !remote.request && !remote.closed)).toHaveLength(2);
    send({ type: "close" });
    expect(remotes.every((remote) => remote.closed)).toBe(true);
  });

  test("replaces a connection that has waited too long", async () => {
    await launch();
    await openSocket(film("avc1"));
    await pass(11_000);
    expect(remotes.slice(1, 3).every((remote) => remote.closed)).toBe(true);
    expect(remotes.slice(3).filter((remote) => !remote.closed)).toHaveLength(2);
  });

  test("resolves names, follows redirects and keeps a connection for each step", async () => {
    await launch();
    respond = (remote) => {
      if (remote.to === "2:10.0.0.53:53") {
        const reply = [0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 9, 0, 4, 10, 0, 0, 7];
        remote.incoming.push(new Uint8Array([...text(remote.request), ...reply]));
      } else if (remote.to === "1:10.0.0.7:80")
        remote.incoming.push(
          text("HTTP/1.1 302 Found\r\nLocation: http://10.0.0.8:82/b?c=1\r\n\r\n"),
        );
    };
    expect(await openSocket(film("avc1"), "http://films.test/a.mp4", "10.0.0.53")).toBeTruthy();
    expect(asked).toHaveLength(0);
    const last = remotes.find((remote) => remote.to === "1:10.0.0.8:82");
    expect(last?.request).toContain("GET /b?c=1 HTTP/1.1\r\nHost: 10.0.0.8:82\r\n");
    const ready = remotes.filter((remote) => !remote.request).map((remote) => remote.to);
    expect(ready.sort()).toEqual(
      ["1:10.0.0.7:80", "1:10.0.0.7:80", "1:10.0.0.8:82", "1:10.0.0.8:82"].sort(),
    );
  });

  test("connects for the other worker, and says when it could not", async () => {
    await launch();
    send({ type: "dial", id: 7, kind: 1, address: 0x0100000a, port: 81 });
    expect(messages.at(-1)).toEqual({ type: "dialed", id: 7, socket: 1000 });
    expect(remotes[0].to).toBe("1:10.0.0.1:81");
  });
});
