import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { RemoteRequest } from "../src/services/remoteServer";

let server: typeof import("../src/services/remoteServer");
let bridge: {
  postMessage: ReturnType<typeof vi.fn>;
  onmessage?: (event: { data: string }) => void;
};

const commands = () =>
  bridge.postMessage.mock.calls.map(([message]) => JSON.parse(message) as Record<string, unknown>);
const latest = (action: string) => commands().filter((command) => command.action === action).pop();
const generation = () => latest("remote:start")?.generation;
const receive = (event: string, fields: Record<string, unknown> = {}, token = generation()) =>
  bridge.onmessage?.({
    data: JSON.stringify({ type: "remote", event, generation: token, ...fields }),
  });
const listening = () => receive("listening", { address: "10.0.2.15", port: 8976 });

async function request(id: number, value: RemoteRequest) {
  receive("request", { id, ...value });
  await vi.waitFor(() => {
    expect(commands().some((command) => command.action === "remote:response" && command.id === id))
      .toBe(true);
  });
  return commands().find((command) => command.action === "remote:response" && command.id === id)!;
}

beforeEach(async () => {
  vi.resetModules();
  localStorage.clear();
  bridge = { postMessage: vi.fn() };
  window.OpenIPTVAndroid = bridge;
  vi.stubGlobal("Worker", vi.fn(() => {
    throw new Error("Android must not start the Samsung socket worker.");
  }));
  server = await import("../src/services/remoteServer");
  server.startRemoteAccess();
});

afterEach(async () => {
  const stopping = server.stopRemoteAccess();
  receive("stopped", {}, latest("remote:stop")?.generation);
  await stopping;
  delete window.OpenIPTVAndroid;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("Android enables direct pairing and starts its native listener without Samsung APIs", () => {
  expect(server.directRemoteAccessSupported()).toBe(true);
  expect(latest("remote:start")).toMatchObject({ port: 8976, generation: expect.any(String) });
  expect(Worker).not.toHaveBeenCalled();
  listening();
  expect(server.remoteAccessState()).toMatchObject({
    status: "listening",
    address: "10.0.2.15",
    port: 8976,
  });
  expect(server.openPairing()).not.toBeNull();
});

test("native HTTP requests use the existing pairing and device authentication boundary", async () => {
  listening();
  const unauthorised = await request(1, {
    method: "GET", path: "/api/v1/state", headers: {}, body: "",
  });
  expect(unauthorised.status).toBe(401);
  const pairing = server.openPairing();
  expect(pairing).not.toBeNull();
  const paired = await request(2, {
    method: "POST",
    path: "/api/v1/pair",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ secret: pairing?.secret, name: "Android fixture browser" }),
  });
  expect(paired.status).toBe(200);
  const credentials = JSON.parse(String(paired.body)) as { deviceId: string; credential: string };
  const authenticated = await request(3, {
    method: "GET",
    path: "/api/v1/state",
    headers: { authorization: `Bearer ${credentials.deviceId}:${credentials.credential}` },
    body: "",
  });
  expect(authenticated.status).toBe(200);
  expect(server.remoteAccessState().connectedDevice).toBe("Android fixture browser");
});

test("backgrounding clears an outstanding pairing session and resume can listen again", () => {
  listening();
  expect(server.openPairing()).not.toBeNull();
  receive("paused");
  expect(server.remoteAccessState()).toMatchObject({ status: "idle", pairing: null, address: "" });
  listening();
  expect(server.remoteAccessState().status).toBe("listening");
  expect(server.openPairing()).not.toBeNull();
});

test("events from a previous native server cannot replace the current endpoint", async () => {
  const previous = generation();
  const stopping = server.stopRemoteAccess();
  receive("stopped");
  await stopping;
  server.startRemoteAccess();
  expect(generation()).not.toBe(previous);
  receive("listening", { address: "192.168.1.99", port: 8976 }, previous);
  expect(server.remoteAccessState().status).toBe("starting");
  listening();
  expect(server.remoteAccessState().address).toBe("10.0.2.15");
});

test("a public listener address is rejected and the native listener is closed", () => {
  receive("listening", { address: "8.8.8.8", port: 8976 });
  expect(server.remoteAccessState().status).toBe("unavailable");
  expect(latest("remote:stop")).toBeDefined();
});

test("an asynchronous response is not delivered to a replacement native transport", async () => {
  listening();
  const old = generation();
  const access = await import("../src/services/deviceAccess");
  let completeAuthentication: (valid: boolean) => void = () => {
    throw new Error("Authentication has not started.");
  };
  const authentication = new Promise<boolean>((resolve) => {
    completeAuthentication = resolve;
  });
  vi.spyOn(access, "authenticateDevice").mockReturnValue(authentication);
  receive("request", {
    id: 9,
    method: "GET",
    path: "/api/v1/state",
    headers: { authorization: "Bearer fixture:credential" },
    body: "",
  });
  expect(access.authenticateDevice).toHaveBeenCalledWith("fixture", "credential");
  const stopping = server.stopRemoteAccess();
  receive("stopped", {}, old);
  await stopping;
  server.startRemoteAccess();
  expect(generation()).not.toBe(old);
  completeAuthentication(false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(commands().filter((command) => command.action === "remote:response" && command.id === 9))
    .toEqual([]);
});
