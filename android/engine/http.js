/**
 * Unrestricted Headers, Request and Response for the on-device server. A WebView's own classes drop Cookie, Origin,
 * User-Agent and Set-Cookie, which the application reads and writes.
 */
const enc = new TextEncoder(), dec = new TextDecoder();

class Headers {
  #map = new Map();
  constructor(init) {
    if (!init) return;
    if (init instanceof Headers) for (const [k, v] of init.raw()) this.append(k, v);
    else if (Array.isArray(init) || typeof init[Symbol.iterator] === "function") for (const [k, v] of init) this.append(k, v);
    else if (typeof init.forEach === "function") init.forEach((v, k) => this.append(k, v));
    else for (const k of Object.keys(init)) if (init[k] !== undefined) this.append(k, init[k]);
  }
  append(k, v) { const key = String(k).toLowerCase(); this.#map.set(key, [...(this.#map.get(key) ?? []), String(v)]); }
  set(k, v) { this.#map.set(String(k).toLowerCase(), [String(v)]); }
  get(k) { const v = this.#map.get(String(k).toLowerCase()); return v ? v.join(", ") : null; }
  has(k) { return this.#map.has(String(k).toLowerCase()); }
  delete(k) { this.#map.delete(String(k).toLowerCase()); }
  getSetCookie() { return [...(this.#map.get("set-cookie") ?? [])]; }
  *raw() { for (const [k, values] of this.#map) for (const v of values) yield [k, v]; }
  *entries() { for (const k of [...this.#map.keys()].sort()) yield [k, this.get(k)]; }
  *keys() { for (const [k] of this.entries()) yield k; }
  *values() { for (const [, v] of this.entries()) yield v; }
  forEach(fn, self) { for (const [k, v] of this.entries()) fn.call(self, v, k, this); }
  [Symbol.iterator]() { return this.entries(); }
}

/** Stands in for a body stream so that a body can be handed from one message to another. */
class BodyRef {
  constructor(bytes) { this.bytes = bytes; }
  async cancel() {}
}

function toBytes(body, headers) {
  if (body === undefined || body === null) return null;
  if (body instanceof BodyRef) return body.bytes;
  if (typeof body === "string") { if (!headers.has("content-type")) headers.set("content-type", "text/plain;charset=UTF-8"); return enc.encode(body); }
  if (body instanceof URLSearchParams) { if (!headers.has("content-type")) headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8"); return enc.encode(String(body)); }
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
  if (Object.prototype.toString.call(body) === "[object ArrayBuffer]") return new Uint8Array(body.slice(0));
  return enc.encode(String(body));
}

class Message {
  #bytes;
  #used = false;
  setBody(body) { this.#bytes = toBytes(body, this.headers); }
  get body() { return this.#bytes === null ? null : new BodyRef(this.#bytes); }
  get bodyUsed() { return this.#used; }
  get bytesForCopy() { return this.#bytes; }
  #take() {
    if (this.#used) throw new TypeError("Body has already been read");
    if (this.#bytes !== null) this.#used = true;
    return this.#bytes ?? new Uint8Array();
  }
  async text() { return dec.decode(this.#take()); }
  async json() { return JSON.parse(await this.text()); }
  async arrayBuffer() { const b = this.#take(); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
}

class Request extends Message {
  constructor(input, init = {}) {
    super();
    const from = input instanceof Request ? input : null;
    this.url = new URL(from ? from.url : String(input)).href;
    this.method = String(init.method ?? from?.method ?? "GET").toUpperCase();
    this.headers = new Headers(init.headers ?? from?.headers);
    this.redirect = init.redirect ?? from?.redirect ?? "follow";
    this.signal = init.signal ?? from?.signal ?? new AbortController().signal;
    this.cf = init.cf ?? from?.cf;
    this.setBody(init.body !== undefined ? init.body : from?.bytesForCopy);
  }
  clone() { return new Request(this); }
}

class Response extends Message {
  constructor(body = null, init = {}) {
    super();
    this.status = init.status ?? 200;
    this.statusText = init.statusText ?? "";
    this.headers = new Headers(init.headers);
    this.url = init.url ?? "";
    this.setBody(body);
  }
  get ok() { return this.status >= 200 && this.status < 300; }
  clone() { return new Response(this.bytesForCopy, { status: this.status, statusText: this.statusText, headers: this.headers, url: this.url }); }
  static json(data, init = {}) {
    const headers = new Headers(init.headers);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    return new Response(JSON.stringify(data), { ...init, headers });
  }
  static redirect(url, status = 302) { return new Response(null, { status, headers: { location: String(url) } }); }
}

Object.assign(globalThis, { Headers, Request, Response });
