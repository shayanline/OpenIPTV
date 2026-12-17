import { beforeEach, describe, expect, test, vi } from "vitest";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }

  open() {
    this.onopen?.();
  }

  emit(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }

  close() {
    this.closed = true;
  }
}

class FakeWorker {
  static instances: FakeWorker[] = [];
  messages: unknown[] = [];
  terminated = false;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;

  constructor(public url: string) {
    FakeWorker.instances.push(this);
  }

  postMessage(message: unknown) {
    this.messages.push(message);
  }

  terminate() {
    this.terminated = true;
  }

  emit(data: unknown) {
    this.onmessage?.({ data });
  }
}

async function load() {
  vi.resetModules();
  const server = await import("../src/services/remoteServer");
  const access = await import("../src/services/deviceAccess");
  const protocol = await import("../src/services/remoteProtocol");
  return { ...server, ...access, ...protocol };
}

beforeEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  FakeWorker.instances = [];
  FakeEventSource.instances = [];
  vi.unstubAllGlobals();
  delete (window as unknown as { webapis?: unknown }).webapis;
});

describe("private TV addresses", () => {
  test("accepts private IPv4 addresses only", async () => {
    const { isPrivateIPv4 } = await load();

    expect(isPrivateIPv4("10.2.3.4")).toBe(true);
    expect(isPrivateIPv4("172.16.0.1")).toBe(true);
    expect(isPrivateIPv4("172.31.255.254")).toBe(true);
    expect(isPrivateIPv4("192.168.1.20")).toBe(true);
    expect(isPrivateIPv4("127.0.0.1")).toBe(false);
    expect(isPrivateIPv4("172.32.0.1")).toBe(false);
    expect(isPrivateIPv4("8.8.8.8")).toBe(false);
    expect(isPrivateIPv4("not-an-address")).toBe(false);
  });
});

test("simulated TV onboarding requires its explicit development query", async () => {
  const { developmentRemoteAccess } = await load();

  expect(developmentRemoteAccess("?tv-onboarding")).toBe(true);
  expect(developmentRemoteAccess("?remote")).toBe(false);
  expect(developmentRemoteAccess("")).toBe(false);
});

describe("management lifecycle", () => {
  test("reports an unavailable native transport without attempting a socket", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const server = await load();

    expect(() => server.startRemoteAccess()).not.toThrow();
    expect(FakeWorker.instances).toHaveLength(0);
    expect(server.remoteAccessState()).toMatchObject({
      status: "unavailable",
      error: "This TV runtime does not provide a direct management server.",
    });
  });

  test("reports a network API exception and can retry after it recovers", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const getIp = vi.fn((): string => {
      throw new Error("Network access denied");
    });
    (window as unknown as { webapis: unknown }).webapis = { network: { getIp } };
    const server = await load();

    expect(() => server.startRemoteAccess()).not.toThrow();
    expect(server.remoteAccessState()).toMatchObject({
      status: "unavailable",
      address: "",
      port: 0,
      error: "Network access denied",
    });
    expect(FakeWorker.instances).toHaveLength(0);

    getIp.mockImplementation(() => "192.168.1.8");
    server.startRemoteAccess();
    expect(FakeWorker.instances).toHaveLength(1);
  });

  test("starts with Samsung's private address and reports listening", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    (window as unknown as { webapis: unknown }).webapis = {
      network: { getIp: () => "192.168.1.8" },
    };
    const server = await load();
    const states: string[] = [];
    server.subscribeRemoteAccess((state) => states.push(state.status));

    server.startRemoteAccess();
    const worker = FakeWorker.instances[0];
    expect(worker.messages[0]).toEqual({
      type: "start",
      address: "192.168.1.8",
      port: 8976,
    });
    worker.emit({ type: "listening", address: "192.168.1.8", port: 8976 });

    expect(server.remoteAccessState().status).toBe("listening");
    expect(states).toContain("listening");
  });

  test("opens pairing only while listening and clears it on expiry or cancel", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", FakeWorker);
    (window as unknown as { webapis: unknown }).webapis = {
      network: { getIp: () => "192.168.1.8" },
    };
    const server = await load();
    expect(server.openPairing()).toBeNull();
    server.startRemoteAccess();
    FakeWorker.instances[0].emit({
      type: "listening",
      address: "192.168.1.8",
      port: 8976,
    });

    expect(server.openPairing()).toBeTruthy();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(server.remoteAccessState().pairing).toBeNull();
    expect(server.remoteAccessState().pairingError).toBe(true);

    expect(server.openPairing()).toBeTruthy();
    expect(server.remoteAccessState().pairingError).toBe(false);
    server.cancelPairing();
    expect(server.remoteAccessState().pairing).toBeNull();
  });

  test("Welcome rotates expired sessions silently until its owner cancels", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", FakeWorker);
    (window as unknown as { webapis: unknown }).webapis = {
      network: { getIp: () => "192.168.1.8" },
    };
    const server = await load();
    server.startRemoteAccess();
    FakeWorker.instances[0].emit({
      type: "listening",
      address: "192.168.1.8",
      port: 8976,
    });
    const first = server.openPairing(true);
    if (!first) throw new Error("pairing did not open");
    const errors: boolean[] = [];
    const unsubscribe = server.subscribeRemoteAccess((state) => {
      errors.push(state.pairingError);
    });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const renewed = server.remoteAccessState().pairing;
    expect(!!renewed).toBe(true);
    expect(renewed?.secret === first.secret).toBe(false);
    expect(renewed?.expiresAt).toBeGreaterThan(first.expiresAt);
    expect(errors.some(Boolean)).toBe(false);
    server.cancelPairing();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(server.remoteAccessState().pairing).toBeNull();
    expect(server.remoteAccessState().pairingError).toBe(false);
    unsubscribe();
  });

  test("an expired Welcome request rotates before a delayed timer can report an error", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", FakeWorker);
    (window as unknown as { webapis: unknown }).webapis = {
      network: { getIp: () => "192.168.1.8" },
    };
    const server = await load();
    server.startRemoteAccess();
    FakeWorker.instances[0].emit({
      type: "listening",
      address: "192.168.1.8",
      port: 8976,
    });
    const first = server.openPairing(true);
    if (!first) throw new Error("pairing did not open");
    vi.setSystemTime(first.expiresAt + 1);
    const response = await server.routeRemoteRequest({
      method: "POST",
      path: "/api/v1/pair",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: first.secret, name: "Device" }),
    });
    expect(response.status).toBe(410);
    expect(!!server.remoteAccessState().pairing).toBe(true);
    expect(server.remoteAccessState().pairingError).toBe(false);
    expect(server.remoteAccessState().pairing?.secret === first.secret).toBe(false);
  });

  test("a failed renewal exposes recovery without repeatedly generating new sessions", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    (window as unknown as { webapis: unknown }).webapis = {
      network: { getIp: () => "192.168.1.8" },
    };
    const server = await load();
    server.startRemoteAccess();
    FakeWorker.instances[0].emit({
      type: "listening",
      address: "192.168.1.8",
      port: 8976,
    });
    const random = vi.spyOn(crypto, "getRandomValues").mockImplementation(() => {
      throw new Error("random source unavailable");
    });
    try {
      expect(server.openPairing(true)).toBeNull();
      expect(server.remoteAccessState().pairingError).toBe(true);
      expect(server.remoteAccessState().pairing).toBeNull();
      expect(random).toHaveBeenCalledOnce();
    } finally {
      random.mockRestore();
    }
    expect(!!server.openPairing(true)).toBe(true);
    expect(server.remoteAccessState().pairingError).toBe(false);
  });

  test("returns an internal response when request handling rejects", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    (window as unknown as { webapis: unknown }).webapis = {
      network: { getIp: () => "192.168.1.8" },
    };
    const server = await load();
    server.startRemoteAccess();
    const worker = FakeWorker.instances[0];
    worker.emit({ type: "listening", address: "192.168.1.8", port: 8976 });
    const pairing = server.openPairing();
    if (!pairing) throw new Error("pairing did not open");
    vi.spyOn(crypto.subtle, "digest").mockRejectedValue(new Error("digest failed"));

    worker.emit({
      type: "request",
      id: 9,
      method: "POST",
      path: "/api/v1/pair",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: pairing.secret, name: "Device" }),
    });

    await vi.waitFor(() =>
      expect(worker.messages).toContainEqual(
        expect.objectContaining({ type: "response", id: 9, status: 500 }),
      ),
    );
    expect(server.remoteAccessState()).toMatchObject({ pairing: null, pairingError: true });
  });

  test("fails closed when the address is public or bindings fail", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    (window as unknown as { webapis: unknown }).webapis = {
      network: { getIp: () => "203.0.113.7" },
    };
    const server = await load();

    server.startRemoteAccess();
    expect(FakeWorker.instances).toHaveLength(0);
    expect(server.remoteAccessState().status).toBe("unavailable");

    (window as unknown as { webapis: unknown }).webapis = {
      network: { getIp: () => "192.168.1.8" },
    };
    server.startRemoteAccess();
    const failedWorker = FakeWorker.instances[0];
    failedWorker.emit({ type: "error", reason: "no socket bindings" });
    expect(server.remoteAccessState().error).toContain("no socket bindings");
    expect(failedWorker.terminated).toBe(true);

    server.startRemoteAccess();
    expect(FakeWorker.instances).toHaveLength(2);
  });

  test("closes before restart and invalidates pairing when stopping", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    (window as unknown as { webapis: unknown }).webapis = {
      network: { getIp: () => "192.168.1.8" },
    };
    const server = await load();
    server.startRemoteAccess();
    const worker = FakeWorker.instances[0];
    worker.emit({ type: "listening", address: "192.168.1.8", port: 8976 });
    const pairing = server.openPairing();
    if (!pairing) throw new Error("pairing did not open");

    const stopping = server.stopRemoteAccess();
    server.startRemoteAccess();
    await Promise.resolve();
    expect(worker.terminated).toBe(false);
    expect(FakeWorker.instances).toHaveLength(1);
    worker.emit({ type: "stopped" });
    await stopping;

    expect(worker.terminated).toBe(true);
    expect(FakeWorker.instances).toHaveLength(2);
    expect(await server.pairDevice({ secret: pairing.secret, name: "Stale" })).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});

describe("development bridge lifecycle", () => {
  test("starts from Vite bridge information and uses the remote page path", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          address: "192.168.1.44",
          port: 49862,
          remotePath: "/remote/index.html",
        }),
      }),
    );
    const server = await load();

    await server.startDevelopmentRemoteAccess();

    expect(server.remoteAccessState()).toMatchObject({
      status: "listening",
      address: "192.168.1.44",
      port: 49862,
      remotePath: "/remote/index.html",
    });
    expect(FakeEventSource.instances[0].url).toBe("/__openiptv/remote/events");
  });

  test("returns to listening when the development event stream reconnects", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          address: "192.168.1.44",
          port: 49862,
          remotePath: "/remote/index.html",
        }),
      }),
    );
    const server = await load();
    await server.startDevelopmentRemoteAccess();
    const events = FakeEventSource.instances[0];

    events.onerror?.();
    expect(server.remoteAccessState().status).toBe("unavailable");
    events.open();

    expect(server.remoteAccessState()).toMatchObject({ status: "listening", error: "" });
  });

  test("coalesces concurrent development startup into one event stream", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          address: "192.168.1.44",
          port: 49862,
          remotePath: "/remote/index.html",
        }),
      }),
    );
    const server = await load();

    await Promise.all([
      server.startDevelopmentRemoteAccess(),
      server.startDevelopmentRemoteAccess(),
    ]);

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(server.remoteAccessState().status).toBe("listening");
  });

  test("returns to idle when development startup is cancelled", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    let release: (value: unknown) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      ),
    );
    const server = await load();
    const starting = server.startDevelopmentRemoteAccess();
    expect(server.remoteAccessState().status).toBe("starting");

    await server.stopRemoteAccess();
    release({
      ok: true,
      json: async () => ({
        address: "192.168.1.44",
        port: 49862,
        remotePath: "/remote/index.html",
      }),
    });
    await starting;

    expect(server.remoteAccessState().status).toBe("idle");
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  test("stops reconnecting when another laptop tab replaces this bridge owner", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          address: "192.168.1.44",
          port: 49862,
          remotePath: "/remote/index.html",
        }),
      }),
    );
    const server = await load();
    await server.startDevelopmentRemoteAccess();
    const events = FakeEventSource.instances[0];

    events.emit({ type: "replaced" });

    expect(events.closed).toBe(true);
    expect(server.remoteAccessState()).toMatchObject({
      status: "unavailable",
      error: "another simulated TV tab took over",
    });
  });

  test("routes development events through the existing remote API and posts the response", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          address: "192.168.1.44",
          port: 49862,
          remotePath: "/remote/index.html",
        }),
      })
      .mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    const server = await load();
    await server.startDevelopmentRemoteAccess();

    FakeEventSource.instances[0].emit({
      id: 7,
      method: "GET",
      path: "/api/v1/status",
      headers: {},
      body: "",
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    expect(fetchMock.mock.calls[1][0]).toBe("/__openiptv/remote/responses/7");
    const posted = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(posted.status).toBe(200);
    expect(JSON.parse(posted.body).name).toBe("OpenIPTV");
  });

  test("closes the development event stream when remote access stops", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          address: "192.168.1.44",
          port: 49862,
          remotePath: "/remote/index.html",
        }),
      }),
    );
    const server = await load();
    await server.startDevelopmentRemoteAccess();

    await server.stopRemoteAccess();

    expect(FakeEventSource.instances[0].closed).toBe(true);
    expect(server.remoteAccessState().status).toBe("idle");
  });

  test("reports unavailable when Vite bridge information cannot be read", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const server = await load();

    await server.startDevelopmentRemoteAccess();

    expect(server.remoteAccessState()).toMatchObject({
      status: "unavailable",
      error: "offline",
    });
  });
});

describe("management API", () => {
  test("rejects pairing requests with unknown fields or two credentials", async () => {
    const server = await load();
    const session = server.createPairingSession();

    const unknown = await server.routeRemoteRequest({
      method: "POST",
      path: "/api/v1/pair",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: session.secret, name: "Device", admin: true }),
    });
    const ambiguous = await server.routeRemoteRequest({
      method: "POST",
      path: "/api/v1/pair",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: session.secret, code: session.code, name: "Device" }),
    });

    expect(unknown.status).toBe(400);
    expect(ambiguous.status).toBe(400);
  });

  test("pairs, authenticates state, applies commands, and rejects stale revisions", async () => {
    const server = await load();
    const session = server.createPairingSession();
    const paired = await server.routeRemoteRequest({
      method: "POST",
      path: "/api/v1/pair",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: session.secret, name: "Shayan's device" }),
    });
    expect(paired.status).toBe(200);
    const credential = JSON.parse(paired.body) as { deviceId: string; credential: string };
    const authorization = `Bearer ${credential.deviceId}:${credential.credential}`;

    const state = await server.routeRemoteRequest({
      method: "GET",
      path: "/api/v1/state",
      headers: { authorization },
      body: "",
    });
    expect(state.status).toBe(200);

    const unknownEnvelope = await server.routeRemoteRequest({
      method: "POST",
      path: "/api/v1/command",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({
        id: "unknown-envelope",
        revision: 0,
        command: { type: "setting", key: "showClock", value: false },
        admin: true,
      }),
    });
    expect(unknownEnvelope.status).toBe(400);

    const command = await server.routeRemoteRequest({
      method: "POST",
      path: "/api/v1/command",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({
        id: "clock",
        epoch: JSON.parse(state.body).epoch,
        revision: 0,
        command: { type: "setting", key: "showClock", value: false },
      }),
    });
    expect(command.status).toBe(200);

    const stale = await server.routeRemoteRequest({
      method: "POST",
      path: "/api/v1/command",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({
        id: "logos",
        revision: 0,
        command: { type: "setting", key: "showLogos", value: false },
      }),
    });
    expect(stale.status).toBe(409);
  });

  test("paired setup survives code expiry and provider rejection while revocation remains enforced", async () => {
    vi.useFakeTimers();
    const server = await load();
    const session = server.createPairingSession();
    const response = await server.routeRemoteRequest({
      method: "POST",
      path: "/api/v1/pair",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: session.secret, name: "Device" }),
    });
    expect(response.status).toBe(200);
    const paired = JSON.parse(response.body) as { deviceId: string; credential: string };
    const authorization = `Bearer ${paired.deviceId}:${paired.credential}`;
    vi.setSystemTime(session.expiresAt + 60_000);
    const { useChannels } = await import("../src/stores/channels");
    const activate = vi
      .spyOn(useChannels.getState(), "activatePlaylist")
      .mockResolvedValue({ count: 1, error: "" });
    const provider = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 401 })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "#EXTM3U\n#EXTINF:-1,Fixture\nhttps://example.invalid/live.m3u8",
      });
    vi.stubGlobal("fetch", provider);
    const command = (id: string) =>
      server.routeRemoteRequest({
        method: "POST",
        path: "/api/v1/command",
        headers: { authorization, "content-type": "application/json" },
        body: JSON.stringify({
          id,
          revision: server.remoteSnapshot().revision,
          command: {
            type: "setup",
            locale: "en",
            name: "Fixture",
            source: { kind: "m3u", url: "https://example.invalid/list.m3u" },
          },
        }),
      });
    try {
      const rejected = await command("provider-rejected");
      expect(rejected.status).toBe(400);
      expect(JSON.parse(rejected.body).message).toContain("playlist provider");
      const added = await command("provider-recovered");
      expect(added.status).toBe(200);
      expect(JSON.parse(added.body).ok).toBe(true);
      expect(activate).toHaveBeenCalledOnce();
      expect(provider).toHaveBeenCalledTimes(2);
      expect(
        provider.mock.calls.every(([url]) => url === "https://example.invalid/list.m3u"),
      ).toBe(true);
      server.revokePairedDevice(paired.deviceId);
      const revoked = await command("after-revocation");
      expect(revoked.status).toBe(401);
      expect(provider).toHaveBeenCalledTimes(2);
    } finally {
      activate.mockRestore();
    }
  });

  test("rejects missing and revoked credentials without affecting another device", async () => {
    const server = await load();
    const firstSession = server.createPairingSession();
    const first = await server.pairDevice({ secret: firstSession.secret, name: "First" });
    const secondSession = server.createPairingSession();
    const second = await server.pairDevice({ secret: secondSession.secret, name: "Second" });
    if (!first.ok || !second.ok) throw new Error("pairing failed");

    const missing = await server.routeRemoteRequest({
      method: "GET",
      path: "/api/v1/state",
      headers: {},
      body: "",
    });
    expect(missing.status).toBe(401);

    server.revokePairedDevice(first.deviceId);
    const revoked = await server.routeRemoteRequest({
      method: "GET",
      path: "/api/v1/state",
      headers: { authorization: `Bearer ${first.deviceId}:${first.credential}` },
      body: "",
    });
    const remaining = await server.routeRemoteRequest({
      method: "GET",
      path: "/api/v1/state",
      headers: { authorization: `Bearer ${second.deviceId}:${second.credential}` },
      body: "",
    });

    expect(revoked.status).toBe(401);
    expect(remaining.status).toBe(200);
  });
});

async function authorisation(server: Awaited<ReturnType<typeof load>>) {
  const session = server.createPairingSession();
  const paired = await server.pairDevice({ secret: session.secret, name: "Phone" });
  if (!paired.ok) throw new Error("pairing failed");
  return `Bearer ${paired.deviceId}:${paired.credential}`;
}

test("requires authentication for lineup routes and the playlist source query", async () => {
  const server = await load();
  for (const path of [
    "/api/v1/lineup/query",
    "/api/v1/lineup/mutation",
    "/api/v1/playlist/source",
  ]) {
    const response = await server.routeRemoteRequest({
      method: "POST",
      path,
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(401);
  }
});

test("the authenticated source query returns only the requested version and keeps state redacted", async () => {
  const server = await load();
  const authorization = await authorisation(server);
  const { useSettings } = await import("../src/stores/settings");
  const source = {
    kind: "m3u" as const,
    url: "https://example.invalid/list.m3u?token=test-only-credential",
  };
  useSettings.setState({
    playlists: [{ id: "one", name: "Private", source, sourceVersion: 3 }],
    activePlaylistId: "one",
  });
  const request = {
    method: "POST",
    path: "/api/v1/playlist/source",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify({ playlistId: "one", sourceVersion: 3 }),
  };
  const response = await server.routeRemoteRequest(request);
  expect(response.status).toBe(200);
  expect(JSON.parse(response.body)).toEqual({
    ok: true,
    playlistId: "one",
    sourceVersion: 3,
    source,
  });
  const stale = await server.routeRemoteRequest({
    ...request,
    body: JSON.stringify({ playlistId: "one", sourceVersion: 2 }),
  });
  expect(stale.status).toBe(409);
  expect(stale.body).not.toContain("test-only-credential");
  const state = await server.routeRemoteRequest({
    method: "GET",
    path: "/api/v1/state",
    headers: { authorization },
    body: "",
  });
  expect(state.body).not.toContain("test-only-credential");
});

test("rejects non JSON and unknown envelope fields", async () => {
  const server = await load();
  const authorization = await authorisation(server);
  const nonJson = await server.routeRemoteRequest({
    method: "POST",
    path: "/api/v1/lineup/query",
    headers: { authorization, "content-type": "text/plain" },
    body: "{}",
  });
  const unknown = await server.routeRemoteRequest({
    method: "POST",
    path: "/api/v1/lineup/query",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify({ playlistId: "one", revision: 0, scope: "channels", admin: true }),
  });
  expect(nonJson.status).toBe(415);
  expect(unknown.status).toBe(400);
});

test("maps conflict to HTTP 409", async ({ onTestFinished }) => {
  const server = await load();
  const authorization = await authorisation(server);
  const personalDisk = await import("../src/services/personalDisk");
  const read = vi.spyOn(personalDisk, "readLineup").mockResolvedValue({
    version: 1,
    revision: 4,
    personalisation: {},
  });
  onTestFinished(() => read.mockRestore());
  const { useSettings } = await import("../src/stores/settings");
  const lineup = await import("../src/stores/lineup");
  const playlist = {
    id: "one",
    name: "One",
    source: { kind: "m3u" as const, url: "http://example.invalid/one.m3u" },
    sourceVersion: 1,
  };
  useSettings.setState({ playlists: [playlist], activePlaylistId: playlist.id });
  await lineup.adoptCatalogue(
    playlist,
    { channels: [], categories: [] },
    lineup.prepareLineup(playlist),
  );
  const response = await server.routeRemoteRequest({
    method: "POST",
    path: "/api/v1/lineup/query",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify({
      playlistId: playlist.id,
      sourceVersion: playlist.sourceVersion,
      revision: 3,
      scope: "categories",
    }),
  });
  expect(response.status).toBe(409);
  expect(JSON.parse(response.body)).toMatchObject({ reason: "conflict", revision: 4 });
  expect(JSON.parse(response.body).items).toBeUndefined();
  expect(JSON.parse(response.body).snapshot.lineup).toEqual({
    playlistId: playlist.id,
    revision: 4,
    ready: true,
  });
});

test("maps unavailable to HTTP 404", async () => {
  const server = await load();
  const authorization = await authorisation(server);
  const response = await server.routeRemoteRequest({
    method: "POST",
    path: "/api/v1/lineup/mutation",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify({
      id: "missing",
      playlistId: "missing",
      revision: 0,
      mutation: { type: "channel.rename", channelId: "missing", name: "Mine" },
    }),
  });
  expect(response.status).toBe(404);
});

test("maps an unavailable lineup query to HTTP 503", async () => {
  vi.doMock("../src/services/lineupProtocol", () => ({
    queryRemoteLineup: () => ({ ok: false, reason: "unavailable", revision: 0 }),
    mutateRemoteLineup: vi.fn(),
  }));
  const server = await load();
  const authorization = await authorisation(server);
  const response = await server.routeRemoteRequest({
    method: "POST",
    path: "/api/v1/lineup/query",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify({ playlistId: "one", revision: 0, scope: "items" }),
  });
  expect(response.status).toBe(503);
  expect(JSON.parse(response.body).reason).toBe("unavailable");
  vi.doUnmock("../src/services/lineupProtocol");
});

test("maps invalid duplicate number and limit to HTTP 400", async () => {
  vi.doMock("../src/services/lineupProtocol", () => ({
    queryRemoteLineup: () => ({ ok: false, reason: "invalid", revision: 0 }),
    mutateRemoteLineup: vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: "duplicate-number", revision: 0 })
      .mockResolvedValueOnce({ ok: false, reason: "limit", revision: 0 }),
  }));
  const server = await load();
  const authorization = await authorisation(server);
  for (const id of ["duplicate", "limit"]) {
    const response = await server.routeRemoteRequest({
      method: "POST",
      path: "/api/v1/lineup/mutation",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ id }),
    });
    expect(response.status).toBe(400);
  }
  vi.doUnmock("../src/services/lineupProtocol");
});

test("maps persistence to HTTP 500", async () => {
  vi.doMock("../src/services/lineupProtocol", () => ({
    queryRemoteLineup: () => ({ ok: false, reason: "invalid", revision: 0 }),
    mutateRemoteLineup: async () => ({ ok: false, reason: "persistence", revision: 2 }),
  }));
  const server = await load();
  const authorization = await authorisation(server);
  const response = await server.routeRemoteRequest({
    method: "POST",
    path: "/api/v1/lineup/mutation",
    headers: { authorization, "content-type": "application/json" },
    body: "{}",
  });
  expect(response.status).toBe(500);
  vi.doUnmock("../src/services/lineupProtocol");
});
