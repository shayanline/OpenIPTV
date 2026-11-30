import { androidCommand, onAndroid, subscribeAndroid } from "./android";

type Message = Record<string, unknown>;

export interface RemoteTransport {
  onmessage: ((event: { data: Message }) => void) | null;
  onerror: ((event: { message: string }) => void) | null;
  postMessage(message: Message): void;
  terminate(): void;
}

export function isPrivateIPv4(value: string): boolean {
  const parts = value.split(".");
  if (parts.length !== 4) return false;
  const bytes = parts.map(Number);
  if (bytes.some((byte, index) => !/^\d+$/.test(parts[index]) || byte < 0 || byte > 255)) {
    return false;
  }
  return (
    bytes[0] === 10 ||
    (bytes[0] === 172 && bytes[1] >= 16 && bytes[1] <= 31) ||
    (bytes[0] === 192 && bytes[1] === 168)
  );
}

export function directRemoteAccessSupported(): boolean {
  return onAndroid() || typeof window.webapis?.network?.getIp === "function";
}

class AndroidRemoteTransport implements RemoteTransport {
  onmessage: RemoteTransport["onmessage"] = null;
  onerror: RemoteTransport["onerror"] = null;
  private readonly generation = Array.from(crypto.getRandomValues(new Uint32Array(4)))
    .map((value) => value.toString(16).padStart(8, "0"))
    .join("");
  private readonly unsubscribe: () => void;
  private closed = false;

  constructor() {
    this.unsubscribe = subscribeAndroid((message) => {
      if (this.closed || message.type !== "remote" || message.generation !== this.generation) {
        return;
      }
      if (typeof message.event === "string") {
        this.onmessage?.({ data: { ...message, type: message.event } });
      }
    });
  }

  postMessage(message: Message): void {
    if (this.closed) return;
    androidCommand({
      ...message,
      action: `remote:${message.type}`,
      generation: this.generation,
    });
  }

  terminate(): void {
    if (this.closed) return;
    this.postMessage({ type: "stop" });
    this.closed = true;
    this.unsubscribe();
  }
}

class SamsungRemoteTransport implements RemoteTransport {
  onmessage: RemoteTransport["onmessage"] = null;
  onerror: RemoteTransport["onerror"] = null;
  private readonly worker: Worker;

  constructor(private readonly address: string) {
    this.worker = new Worker("./wasm/management-socket.worker.js");
    this.worker.onmessage = ({ data }) => this.onmessage?.({ data });
    this.worker.onerror = ({ message }) => this.onerror?.({ message });
  }

  postMessage(message: Message): void {
    this.worker.postMessage(
      message.type === "start" ? { ...message, address: this.address } : message,
    );
  }

  terminate(): void {
    this.worker.terminate();
  }
}

export function createDirectRemoteTransport(): RemoteTransport {
  if (onAndroid()) return new AndroidRemoteTransport();
  const network = window.webapis?.network;
  if (!network?.getIp) {
    throw new Error("This TV runtime does not provide a direct management server.");
  }
  const address = network.getIp();
  if (!isPrivateIPv4(address)) throw new Error("no private TV address");
  return new SamsungRemoteTransport(address);
}
