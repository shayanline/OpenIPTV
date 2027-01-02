import { md5 } from "js-md5";
import { KodiPlaybackError, type KodiDrm } from "./kodi";

const MAX_LICENSE = 2 * 1024 * 1024;

export interface KodiLicenseContext {
  challenge: Uint8Array;
  sessionId?: Uint8Array;
  keyId?: Uint8Array;
  initData?: Uint8Array;
}

export function licenseBytes(value: ArrayBuffer | ArrayBufferView): Uint8Array {
  const result = ArrayBuffer.isView(value) ?
    new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
  if (result.byteLength > MAX_LICENSE) unsupported();
  return result;
}

function unsupported(): never {
  throw new KodiPlaybackError("KODI_CONFIG_UNSUPPORTED");
}

function binary(bytes: Uint8Array): string {
  if (bytes.length > MAX_LICENSE) unsupported();
  let result = "";
  for (const byte of bytes) result += String.fromCharCode(byte);
  return result;
}

function bytes(value: string): Uint8Array {
  if (value.length > MAX_LICENSE) unsupported();
  const result = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code > 255) unsupported();
    result[index] = code;
  }
  return result;
}

function decodeBase64(value: string): string {
  const text = value.replace(/\s/g, "");
  if (text.length > MAX_LICENSE * 2 || !/^[a-z0-9+/_-]*={0,2}$/i.test(text)) unsupported();
  try {
    return atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  } catch {
    return unsupported();
  }
}

function urlEncode(value: string): string {
  return Array.from(value, (char) => /^[a-z0-9_.~-]$/i.test(char) ? char :
    `%${char.charCodeAt(0).toString(16).padStart(2, "0").toUpperCase()}`).join("");
}

function placeholder(name: string, context: KodiLicenseContext): string {
  const [source, format] = name.split("-");
  const value = source === "CHA" ? context.challenge : source === "SID" ? context.sessionId :
    source === "KID" ? context.keyId : source === "PSSH" ? context.initData : undefined;
  if (!value) return unsupported();
  if (format === "RAW") return binary(value);
  if (format === "B64" || format === "B64U") {
    const encoded = btoa(binary(value));
    return format === "B64U" ? encodeURIComponent(encoded) : encoded;
  }
  if (format === "DEC") return Array.from(value).join(",");
  if (format === "HEX" || format === "UUID") {
    const hex = Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (format === "HEX") return hex;
    if (hex.length !== 32) return unsupported();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  // This digest identifies a provider challenge. It is never an integrity or authentication check.
  if (source === "CHA" && format === "MD5") return md5(value);
  return unsupported();
}

export function kodiLicenseUrl(url: string, context: KodiLicenseContext): string {
  return url.replace(/\{([A-Z]+-[A-Z0-9]+)\}/g, (_, name: string) => {
    if (name !== "CHA-B64U" && name !== "CHA-MD5") unsupported();
    return placeholder(name, context);
  });
}

export function kodiLicenseRequest(entry: KodiDrm, context: KodiLicenseContext): Uint8Array {
  let body = entry.requestData ? decodeBase64(entry.requestData) : binary(context.challenge);
  if (entry.requestData) {
    let size = body.length;
    body = body.replace(/\{([A-Z]+-[A-Z0-9]+)\}/g, (token, name: string) => {
      const value = placeholder(name, context);
      size += value.length - token.length;
      if (size > MAX_LICENSE) unsupported();
      return value;
    });
  }
  for (const wrapper of entry.wrapper ?? []) {
    if (wrapper === "base64") body = btoa(body);
    else if (wrapper === "urlenc") body = urlEncode(body);
    if (body.length > MAX_LICENSE) unsupported();
  }
  return bytes(body);
}

export function kodiInitData(entry: KodiDrm, context: KodiLicenseContext): Uint8Array {
  const data = bytes(decodeBase64(entry.initData ?? ""));
  if (data.length >= 32) {
    const view = new DataView(data.buffer);
    if (view.getUint32(0) === data.length && view.getUint32(4) === 0x70737368) return data;
  }
  if (entry.keySystem !== "com.widevine.alpha") return unsupported();
  const content = binary(data).replace(/\{(UUID|KID)\}/g, (_, token: string) =>
    placeholder(token === "UUID" ? "KID-UUID" : "KID-HEX", context));
  const length: number[] = [];
  let size = content.length;
  do {
    length.push((size & 127) | (size >= 128 ? 128 : 0));
    size >>>= 7;
  } while (size);
  const kid = context.keyId ? [0x12, 16, ...context.keyId] : [];
  const payload = new Uint8Array(kid.length + 1 + length.length + content.length);
  payload.set(kid);
  payload[kid.length] = 0x22;
  payload.set(length, kid.length + 1);
  payload.set(bytes(content), kid.length + 1 + length.length);
  const pssh = new Uint8Array(32 + payload.length);
  const header = new DataView(pssh.buffer);
  header.setUint32(0, pssh.length);
  header.setUint32(4, 0x70737368);
  pssh.set([0xed, 0xef, 0x8b, 0xa9, 0x79, 0xd6, 0x4a, 0xce, 0xa3, 0xc8, 0x27, 0xdc, 0xd5, 0x1d, 0x21, 0xed], 12);
  header.setUint32(28, payload.length);
  pssh.set(payload, 32);
  return pssh;
}

function jsonValue(data: unknown, path: readonly string[]): unknown {
  let current = data;
  for (const name of path) {
    if (current === null || typeof current !== "object") return undefined;
    current = Object.getOwnPropertyDescriptor(current, name)?.value;
  }
  return current;
}

function pathParts(path: string | undefined): string[] {
  return (path ?? "").split("/").filter(Boolean).map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function jsonLicense(text: string, entry: KodiDrm): string {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return unsupported();
  }
  const parts = pathParts(entry.unwrapperPath);
  if (!entry.unwrapperTraverse) {
    const value = jsonValue(data, parts);
    return typeof value === "string" ? value : unsupported();
  }
  const pending: { value: unknown; depth: number }[] = [{ value: data, depth: 0 }];
  const found = new Set<string>();
  let count = 0;
  while (pending.length) {
    const item = pending.pop()!;
    if (++count > 10_000 || item.depth > 64) unsupported();
    const value = jsonValue(item.value, parts);
    if (typeof value === "string") found.add(value);
    if (item.value !== null && typeof item.value === "object") {
      for (const child of Object.values(item.value))
        pending.push({ value: child, depth: item.depth + 1 });
    }
  }
  return found.size === 1 ? Array.from(found)[0] : unsupported();
}

function xmlLicense(text: string, entry: KodiDrm): string {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) return unsupported();
  const document = new DOMParser().parseFromString(text, "application/xml");
  if (document.getElementsByTagName("parsererror").length) return unsupported();
  const root = document.documentElement;
  const parts = pathParts(entry.unwrapperPath);
  const matches = (node: Element, name: string) => node.tagName === name || node.localName === name;
  const read = (node: Element): string | undefined => {
    let current: Element | undefined = node;
    const route = matches(node, parts[0] ?? "") ? parts.slice(1) : parts;
    for (const name of route)
      current = current && Array.from(current.children).find((child) => matches(child, name));
    return current?.textContent ?? undefined;
  };
  if (!entry.unwrapperTraverse) return read(root) ?? unsupported();
  const nodes = [root, ...Array.from(root.getElementsByTagName("*"))];
  if (nodes.length > 10_000) return unsupported();
  const found = new Set(nodes.map(read).filter((value): value is string => value !== undefined));
  return found.size === 1 ? Array.from(found)[0] : unsupported();
}

function automatic(body: string, entry: KodiDrm): string {
  for (let depth = 0; depth < 8; depth++) {
    const text = body.trim();
    if (text.startsWith("{") || text.startsWith("[")) {
      if (entry.unwrapperPath) body = jsonLicense(text, entry);
      else {
        let data: unknown;
        try {
          data = JSON.parse(text);
        } catch {
          return unsupported();
        }
        if (!data || typeof data !== "object") return unsupported();
        const values = Object.values(data);
        if (values.length !== 1 || typeof values[0] !== "string") return unsupported();
        body = values[0];
      }
    } else if (text.startsWith("<")) body = xmlLicense(text, entry);
    else if (text.length >= 4 && /^[a-z0-9+/_-]+={0,2}$/i.test(text)) {
      const decoded = decodeBase64(text);
      if (decoded === body) return body;
      body = decoded;
    } else return body;
    if (body.length > MAX_LICENSE) unsupported();
  }
  return unsupported();
}

export function kodiLicenseResponse(entry: KodiDrm, value: ArrayBuffer | ArrayBufferView): Uint8Array {
  let body = binary(licenseBytes(value));
  for (const wrapper of entry.unwrapper ?? []) {
    if (wrapper === "base64") body = decodeBase64(body);
    else if (wrapper === "json") body = jsonLicense(new TextDecoder().decode(bytes(body)), entry);
    else if (wrapper === "xml") body = xmlLicense(new TextDecoder().decode(bytes(body)), entry);
    else if (wrapper === "auto") body = automatic(body, entry);
    else if (wrapper === "headers") {
      const offset = body.indexOf("\r\n\r\n");
      if (offset < 0) return unsupported();
      body = body.slice(offset + 4);
    }
    if (body.length > MAX_LICENSE) unsupported();
  }
  return bytes(body);
}
