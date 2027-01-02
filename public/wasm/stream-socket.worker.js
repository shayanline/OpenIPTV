/*
 * Fetches a film and serves it to the set's own player on a loopback address.
 *
 * src/services/streamBooster.ts says why. Everything between the provider and the player happens
 * here, because the page can be blocked by the very player that is waiting for these bytes.
 * There is never more than one request upstream: many accounts allow only one connection.
 */
var MB = 1000000;
// Stop fetching with this much in hand, and start again at the lower mark.
var HIGH_BYTES = 48 * MB;
var LOW_BYTES = 24 * MB;
var PROBE_MS = 6000;
// How often the pace is judged, and how many slow readings in a row mean the burst is over.
var WINDOW_MS = 500;
var SLOW_WINDOWS = 3;
// Judged against the best this request has managed, so a provider that gives no opening burst, or
// a network that is simply slow, never looks like one worth asking again.
var SLOW_SHARE = 0.65;
// A request that has gone quiet for this long is asked again.
var QUIET_MS = 8000;
// Accounts limited to one connection may still be counting the one just closed.
var SETTLE_MS = 50;
var RETRY_STEP_MS = 500;
var RETRY_LIMIT = 8;
var WRITE_MAX = 16384;
var TICK_BYTES = 1024 * 1024; // per connection and turn, so messages are still received
var BUSY_MS = 4;
var IDLE_MS = 25;
var REQUEST_MAX = 8192;
var PORT_TRIES = 8;
// How far into an MP4 its index is looked for, and read. One kept at the end is left alone.
var INDEX_MAX = 16 * MB;
var READ_MAX = 256 * 1024; // per read from the provider
var ANSWER_MS = 8000; // for a connection to answer
var DNS_MS = 2000;
// Connections kept ready, in whole requests, and how long one may wait before it is replaced.
var SPARE_ROUNDS = 2;
var SPARE_MS = 10000;
var UPKEEP_MS = 250;
var REDIRECTS = 5;
var STREAM = 1; // socket kinds, as connect_to takes them
var DATAGRAM = 2;
var SOCKET_CALLS = {
  __wasm_socket: "create",
  __wasm_setsockopt: "setSockOpt",
  __wasm_bind: "bind",
  __wasm_listen: "listen",
  __wasm_close: "close",
  __wasm_poll: "poll",
  __wasm_accept: "accept",
  __wasm_recv: "recv",
  __wasm_send: "send",
  __wasm_connect: "connect",
};
var api = null;
var exchange = null;
var clients = new Map();
var nextId = 1;
var timer = null;
var pendingStart = false;
var pendingDials = [];
var film = null;
var serial = 0;
var opens = 0;
var feeding = null; // the one connection being supplied

function fail(reason) {
  clearTimeout(timer);
  release();
  if (film && film.probe) film.probe.abort();
  film = null;
  clients.clear();
  dropSpares();
  opens += 1;
  if (api) api.stop_server();
  api = null;
  self.postMessage({ type: "error", reason: String(reason) });
}

function drop(id) {
  var client = clients.get(id);
  if (!client) return;
  clients.delete(id);
  api.close_client(client.socket);
  if (feeding === client) release();
}

function wait(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

// Stop fetching for the current connection. What it already has is still sent, unless dropped.
function release() {
  var old = feeding;
  feeding = null;
  if (!old) return;
  old.left = true;
  if (old.upstream) old.upstream.abort();
  if (old.wake) old.wake();
}

/*
 * A plain HTTP request over the module's own socket.
 *
 * WHY NOT FETCH. While either of the set's players looks for its place in a film, the browser starts
 * no new request at all, not even from a worker. Measured on a 2024 set: every one waited 30 seconds,
 * which is when the player gave up on the bytes it was waiting for. A seek always needs a new one.
 *
 * Opening a socket is held up in the same way, and takes the whole worker that asked with it. One
 * that is already connected works throughout. So connections are made ahead of time, and by a second
 * worker running this same file, which can be stuck without anything else noticing. Sockets belong
 * to the process, so the number it answers with is good here.
 */
var nameserver = "";
var names = new Map();
var spares = []; // { key, socket, at }, oldest first
var hops = []; // the { address, port } each request goes through, redirects included
var dialer = null;
var dialing = new Map(); // what each connection asked of the dialer is for

function startDialer() {
  var broken = function () {
    dialer = null;
    dialing.forEach(function (settle) { settle(-3); });
    dialing.clear();
  };
  try {
    dialer = new Worker(self.location.href);
  } catch (_error) {
    return; // every request then goes through the browser
  }
  dialer.onerror = broken;
  dialer.onmessage = function (event) {
    if (event.data.type === "error") broken();
    var settle = dialing.get(event.data.id);
    dialing.delete(event.data.id);
    if (settle) settle(event.data.socket);
  };
}

function dial(kind, address, port) {
  return new Promise(function (resolve, reject) {
    if (!dialer) throw new Error("nothing to connect with");
    var id = nextId;
    nextId += 1;
    dialing.set(id, function (socket) {
      if (socket < 0) reject(new Error("no connection, code " + socket));
      else resolve(socket);
    });
    // The module takes the address as it lies in memory, first number lowest.
    var packed = address[0] | (address[1] << 8) | (address[2] << 16) | (address[3] << 24);
    dialer.postMessage({ type: "dial", id: id, kind: kind, address: packed, port: port });
  });
}

function takeSpare(key) {
  for (var i = 0; i < spares.length; i += 1) {
    if (spares[i].key !== key) continue;
    var spare = spares.splice(i, 1)[0];
    i -= 1;
    // Nothing was asked of it, so anything but silence means the provider has closed it.
    if (api.receive_from(spare.socket) === 0) return spare.socket;
    api.close_client(spare.socket);
  }
  return -1;
}

function dropSpares() {
  spares.forEach(function (spare) { if (api) api.close_client(spare.socket); });
  spares = [];
}

// Connect until there are enough for the next few requests. Stops once the film has changed.
async function stock(mine) {
  while (mine === opens && api) {
    var now = performance.now();
    while (spares.length && now - spares[0].at > SPARE_MS) api.close_client(spares.shift().socket);
    var wanted = hops.find(function (hop) {
      var need = hops.filter(function (other) { return other.key === hop.key; }).length;
      var have = spares.filter(function (spare) { return spare.key === hop.key; }).length;
      return have < need * SPARE_ROUNDS;
    });
    if (!wanted) return;
    var socket = await dial(STREAM, wanted.address, wanted.port);
    if (!api) return;
    if (mine !== opens) {
      api.close_client(socket);
      return;
    }
    spares.push({ key: wanted.key, socket: socket, at: performance.now() });
  }
}

async function upkeep(mine) {
  while (mine === opens && api) {
    await wait(UPKEEP_MS);
    // A refusal is tried again on the next turn. What is already waiting still serves.
    await stock(mine).catch(function () {});
  }
}

function numbers(address) {
  var parts = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
  return parts && parts.slice(1).map(Number);
}

async function write(socket, bytes, until, wanted) {
  for (var at = 0; at < bytes.length; ) {
    var length = Math.min(WRITE_MAX, bytes.length - at);
    exchange.set(bytes.subarray(at, at + length));
    var written = api.send_to(socket, length);
    if (written < 0 || performance.now() > until) throw new Error("the request was not taken");
    at += written;
    if (written) continue;
    await wait(BUSY_MS);
    if (!wanted()) throw new Error("abandoned");
  }
}

function letters(text) {
  return Uint8Array.from(text, function (letter) { return letter.charCodeAt(0) & 255; });
}

// The first IPv4 address of a name, asked of the television's own name server.
async function resolve(host) {
  var known = numbers(host);
  if (known) return known;
  // Kept for as long as the film is open, because asking again needs a new socket.
  if (names.has(host)) return names.get(host);
  var server = numbers(nameserver);
  if (!server) throw new Error("no name server");
  var id = Math.floor(Math.random() * 65536);
  var question = host.split(".").map(function (part) {
    return String.fromCharCode(part.length) + part;
  }).join("") + "\0\0\x01\0\x01";
  var head = String.fromCharCode(id >> 8, id & 255) + "\x01\0\0\x01\0\0\0\0\0\0";
  var query = letters(head + question);
  var socket = await dial(DATAGRAM, server, 53);
  var until = performance.now() + DNS_MS;
  try {
    await write(socket, query, until, function () { return true; });
    while (performance.now() < until) {
      var length = api.receive_from(socket);
      if (length < 0) break;
      if (length > query.length && ((exchange[0] << 8) | exchange[1]) === id) {
        var address = firstAddress(exchange.slice(0, length), query.length);
        if (!address) break;
        names.set(host, address);
        return address;
      }
      await wait(BUSY_MS);
    }
  } finally {
    api.close_client(socket);
  }
  throw new Error("the name was not found");
}

function firstAddress(bytes, at) {
  while (at + 12 <= bytes.length) {
    while (bytes[at] && bytes[at] < 192) at += bytes[at] + 1;
    at += bytes[at] ? 2 : 1;
    var type = (bytes[at] << 8) | bytes[at + 1];
    var size = (bytes[at + 8] << 8) | bytes[at + 9];
    at += 10;
    if (type === 1 && size === 4 && at + 4 <= bytes.length) return Array.from(bytes.subarray(at, at + 4));
    at += size;
  }
  return null;
}

// One request and its head, as much like a fetch response as `carry` and `openFilm` need.
async function exchangeHttp(address, start, track) {
  var numbered = await resolve(address.hostname);
  var port = Number(address.port || 80);
  var key = numbered.join(".") + ":" + port;
  var socket = takeSpare(key);
  if (socket < 0) socket = await dial(STREAM, numbered, port);
  var until = performance.now() + ANSWER_MS;
  var open = true;
  var close = function () {
    if (open && api) api.close_client(socket);
    open = false;
  };
  if (!track(close)) {
    close();
    throw new Error("abandoned");
  }
  try {
    await write(socket, letters([
      "GET " + address.pathname + address.search + " HTTP/1.1",
      "Host: " + address.host,
      "User-Agent: " + navigator.userAgent,
      "Accept: */*",
      "Accept-Encoding: identity",
      "Range: bytes=" + start + "-",
      "Connection: close",
    ].join("\r\n") + "\r\n\r\n"), until, function () { return open; });
    var text = "";
    var end = -1;
    while (end < 0) {
      if (!open) throw new Error("abandoned");
      var length = api.receive_from(socket);
      if (length < 0 || performance.now() > until || text.length > 65536) throw new Error("no answer");
      if (length) text += String.fromCharCode.apply(null, exchange.subarray(0, length));
      else await wait(BUSY_MS);
      end = text.indexOf("\r\n\r\n");
    }
    var lines = text.slice(0, end).split("\r\n");
    var headers = new Map();
    lines.slice(1).forEach(function (line) {
      var colon = line.indexOf(":");
      if (colon > 0) headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
    });
    if (headers.has("transfer-encoding") && !headers.has("location")) throw new Error("not plain bytes");
    var rest = letters(text.slice(end + 4));
    return {
      hop: { key: key, address: numbered, port: port },
      status: Number(lines[0].split(" ")[1]),
      headers: { get: function (name) { return headers.has(name) ? headers.get(name) : null; } },
      body: { getReader: function () { return { read: read }; } },
      close: close,
    };
  } catch (error) {
    close();
    throw error;
  }

  async function read() {
    if (rest.length) {
      var first = rest;
      rest = new Uint8Array(0);
      return { value: first };
    }
    var bytes = new Uint8Array(READ_MAX);
    var filled = 0;
    while (filled + WRITE_MAX <= READ_MAX) {
      if (!open) throw new Error("abandoned");
      var length = api.receive_from(socket);
      if (length < 0 && !filled) return { done: true };
      if (length > 0) {
        bytes.set(exchange.subarray(0, length), filled);
        filled += length;
      } else if (filled) break;
      else await wait(BUSY_MS);
    }
    return { value: bytes.subarray(0, filled) };
  }
}

async function askSocket(url, start, onAbort) {
  var given = false;
  var close = function () {};
  var abort = function () {
    given = true;
    close();
  };
  onAbort(abort);
  var address = new URL(url);
  var passed = [];
  for (var i = 0; i <= REDIRECTS; i += 1) {
    if (address.protocol !== "http:" || address.username) throw new Error("not plain http");
    var response = await exchangeHttp(address, start, function (end) {
      close = end;
      return !given;
    });
    passed.push(response.hop);
    var next = response.status >= 300 && response.status < 400 && response.headers.get("location");
    if (!next) {
      hops = passed;
      return { response: response, abort: abort };
    }
    response.close();
    address = new URL(next, address);
  }
  throw new Error("too many redirects");
}

// Over the socket when it can be, settled by the first request for each film.
function ask(url, start, onAbort) {
  return film && !film.sockets ? askFetch(url, start, onAbort) : askSocket(url, start, onAbort);
}

// `onAbort` hands out the way to give up at once, since the answer may be seconds away.
function askFetch(url, start, onAbort) {
  var controller = new AbortController();
  var abort = function () { controller.abort(); };
  onAbort(abort);
  return fetch(url, {
    headers: { Range: "bytes=" + start + "-" },
    cache: "no-store",
    credentials: "omit",
    signal: controller.signal,
  }).then(function (response) { return { response: response, abort: abort }; });
}

function closeFilm() {
  opens += 1;
  var old = film;
  film = null;
  hops = [];
  names.clear();
  dropSpares();
  if (old && old.probe) old.probe.abort();
  Array.from(clients.keys()).forEach(drop);
}

// Calls `each(name, body, end, start)` for every MP4 box between two offsets.
function boxes(bytes, start, end, each) {
  var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  while (start + 8 <= end) {
    var size = view.getUint32(start);
    if (size < 8 || start + size > end) return;
    var name = String.fromCharCode.apply(null, bytes.subarray(start + 4, start + 8));
    each(name, start + 8, start + size, start);
    start += size;
  }
}

/*
 * Where the leftover protection headers of an unprotected film are.
 *
 * AVPlay refuses any MP4 that has a `pssh` box, including the many whose tracks are not encrypted
 * and only kept it from their source. Those are renamed to `free`, the box every player skips.
 * A film with an encrypted track is left exactly as it is.
 */
function leftovers(bytes, start, end) {
  var found = [];
  var encrypted = false;
  function look(name, body, stop, at) {
    if (name === "pssh") found.push(at + 4);
    else if (name === "encv" || name === "enca") encrypted = true;
    else if (/^(trak|mdia|minf|stbl)$/.test(name)) boxes(bytes, body, stop, look);
    else if (name === "stsd") boxes(bytes, body + 8, stop, look);
  }
  boxes(bytes, start, end, look);
  return encrypted ? [] : found;
}

// Read the index from the front of an MP4. What was read is kept for the player.
async function inspect(probe) {
  var reader = probe.response.body.getReader();
  var bytes = new Uint8Array(2 * MB);
  var length = 0;
  async function need(count) {
    while (length < count) {
      var read = await reader.read();
      if (read.done) return false;
      if (length + read.value.length > bytes.length) {
        var larger = new Uint8Array(Math.max(bytes.length * 2, length + read.value.length));
        larger.set(bytes.subarray(0, length));
        bytes = larger;
      }
      bytes.set(read.value, length);
      length += read.value.length;
    }
    return true;
  }
  var found = [];
  var at = 0;
  while (at < INDEX_MAX && (await need(at + 8))) {
    var size = new DataView(bytes.buffer).getUint32(at);
    var name = String.fromCharCode.apply(null, bytes.subarray(at + 4, at + 8));
    if (size < 8 || name === "mdat" || at + size > INDEX_MAX) break;
    if (name === "moov") {
      if (await need(at + size)) found = leftovers(bytes, at + 8, at + size);
      break;
    }
    at += size;
  }
  probe.reader = reader;
  probe.held = bytes.subarray(0, length);
  return found;
}

// Rename the boxes found above wherever they fall in these bytes.
function cover(renames, bytes, position) {
  renames.forEach(function (at) {
    for (var i = 0; i < 4; i += 1) {
      var index = at + i - position;
      if (index >= 0 && index < bytes.length) bytes[index] = "free".charCodeAt(i);
    }
  });
}

async function openFilm(message) {
  closeFilm();
  var mine = opens;
  var give = function () {};
  var timer = setTimeout(function () { give(); }, PROBE_MS);
  var probe = null;
  var hold = function (abort) { give = abort; };
  var sockets = true;
  nameserver = message.nameserver || "";
  try {
    probe = await ask(message.url, 0, hold);
  } catch (_error) {
    // Encrypted, compressed or unresolved. The browser can still fetch it, except during a seek.
    sockets = false;
  }
  if (!sockets && mine === opens) {
    try {
      probe = await askFetch(message.url, 0, hold);
    } catch (_error) {
      /* answered below, with every other reason to leave the address alone */
    }
  }
  var headers = probe && probe.response.headers;
  var range = /^bytes 0-\d+\/(\d+)$/.exec((headers && headers.get("content-range")) || "");
  var text = /^text\//i.test((headers && headers.get("content-type")) || "");
  var good = probe && probe.response.status === 206 && probe.response.body && range && !text;
  var renames = [];
  if (good && /^(mp4|m4v|mov)$/.test(message.extension)) {
    try {
      renames = await inspect(probe);
    } catch (_error) {
      good = false;
    }
  }
  // Before the player is let near the address, since it may look for its place straight away.
  if (good && sockets) await stock(mine).catch(function () {});
  clearTimeout(timer);
  if (mine !== opens || !good) {
    if (probe) probe.abort();
    self.postMessage({ type: "opened", id: message.id, path: null });
    return;
  }
  serial += 1;
  film = {
    url: message.url,
    path: "/" + serial + "." + message.extension,
    mime: message.mime,
    total: Number(range[1]),
    renames: renames,
    sockets: sockets,
    probe: probe, // kept for the player's first request
  };
  self.postMessage({ type: "opened", id: message.id, path: film.path });
  if (sockets) void upkeep(mine);
}

function push(client, bytes) {
  client.queue.push(bytes);
  client.ahead += bytes.length;
}

function reply(client, head, last) {
  var text = head.join("\r\n") + "\r\nConnection: close\r\n\r\n";
  push(client, Uint8Array.from(text, function (letter) { return letter.charCodeAt(0); }));
  client.last = last;
}

function answer(client, method, path, range) {
  if (!film || path !== film.path || !/^(GET|HEAD)$/.test(method)) {
    reply(client, ["HTTP/1.1 404 Not Found", "Content-Length: 0"], true);
    return;
  }
  var asked = /^bytes=(\d*)-(\d*)$/.exec(range);
  var start = 0;
  var end = film.total - 1;
  if (asked && asked[1]) {
    start = Number(asked[1]);
    if (asked[2]) end = Math.min(end, Number(asked[2]));
  } else if (asked && asked[2]) start = Math.max(0, film.total - Number(asked[2]));
  if (start > end) {
    var size = "Content-Range: bytes */" + film.total;
    reply(client, ["HTTP/1.1 416 Range Not Satisfiable", size, "Content-Length: 0"], true);
    return;
  }
  var head = [
    asked ? "HTTP/1.1 206 Partial Content" : "HTTP/1.1 200 OK",
    "Content-Type: " + film.mime,
    "Accept-Ranges: bytes",
    "Content-Length: " + (end - start + 1),
  ];
  if (asked) head.push("Content-Range: bytes " + start + "-" + end + "/" + film.total);
  reply(client, head, method === "HEAD");
  if (method === "HEAD") return;

  // The player has moved elsewhere in the file, and only one request may be open upstream.
  if (feeding) drop(feeding.id);
  client.position = start;
  client.end = end;
  feeding = client;
  void feed(film, client);
}

// Keep one connection supplied until its range is complete, the player leaves, or nothing answers.
async function feed(source, to) {
  var failures = 0;
  var upstream = source.probe;
  source.probe = null;
  if (upstream && to.position !== 0) {
    upstream.abort();
    upstream = null;
    await wait(SETTLE_MS);
  }
  to.upstream = upstream;
  while (!to.left && to.position <= to.end) {
    if (to.ahead >= HIGH_BYTES) {
      // Closed rather than left waiting, so the next request starts with a fresh burst.
      await new Promise(function (resolve) { to.wake = resolve; });
      to.wake = null;
      continue;
    }
    var before = to.position;
    try {
      if (!upstream) {
        upstream = await ask(source.url, to.position, function (abort) {
          to.upstream = { abort: abort };
        });
      }
      if (upstream.response.status === 206 && upstream.response.body) await carry(source, to, upstream);
    } catch (_error) {
      /* refused, cut off or abandoned: what matters below is whether anything arrived */
    }
    if (upstream) upstream.abort();
    upstream = null;
    to.upstream = null;
    if (to.left) return;
    failures = to.position > before ? 0 : failures + 1;
    if (failures > RETRY_LIMIT) {
      // Ending short lets the player report it, and the ordinary recovery decide what to do.
      drop(to.id);
      return;
    }
    await wait(SETTLE_MS + failures * RETRY_STEP_MS);
  }
  if (to.left) return;
  to.last = true;
  if (feeding === to) feeding = null;
}

// Hand over one response until it ends, enough is in hand, or its opening burst is spent.
async function carry(source, to, upstream) {
  var reader = upstream.reader || upstream.response.body.getReader();
  var held = upstream.held;
  var since = performance.now();
  var arrived = 0;
  var best = 0;
  var slow = 0;
  while (to.position <= to.end && to.ahead < HIGH_BYTES) {
    var quiet = setTimeout(upstream.abort, QUIET_MS);
    var read;
    try {
      read = held && held.length ? { value: held } : await reader.read();
      held = null;
    } finally {
      clearTimeout(quiet);
    }
    if (read.done || to.left) return;
    var bytes = read.value.subarray(0, to.end - to.position + 1);
    cover(source.renames, bytes, to.position);
    to.position += bytes.length;
    arrived += bytes.length;
    push(to, bytes);

    var elapsed = performance.now() - since;
    if (elapsed < WINDOW_MS) continue;
    var pace = arrived / elapsed;
    best = Math.max(best, pace);
    slow = pace < best * SLOW_SHARE ? slow + 1 : 0;
    since += elapsed;
    arrived = 0;
    // With plenty in hand the slower pace is enough, and asking again would be for nothing.
    if (slow >= SLOW_WINDOWS && to.ahead < LOW_BYTES) {
      self.postMessage({ type: "renewed" });
      return;
    }
  }
}

function request(id, client) {
  var end = client.text.indexOf("\r\n\r\n");
  if (end < 0) {
    if (client.text.length > REQUEST_MAX) drop(id);
    return;
  }
  client.asked = true;
  var lines = client.text.slice(0, end).split("\r\n");
  var first = lines[0].split(" ");
  var range = "";
  for (var i = 1; i < lines.length; i += 1) {
    if (/^range:/i.test(lines[i])) range = lines[i].slice(6).trim();
  }
  answer(client, first[0], first[1] || "", range);
}

function serve(id, client) {
  var received = api.receive_from(client.socket);
  if (received < 0) {
    drop(id);
    return;
  }
  if (received > 0 && !client.asked) {
    client.text += String.fromCharCode.apply(null, exchange.subarray(0, received));
    request(id, client);
  }
  var sent = 0;
  while (client.queue.length && sent < TICK_BYTES) {
    var chunk = client.queue[0];
    var length = Math.min(WRITE_MAX, chunk.length - client.offset);
    exchange.set(chunk.subarray(client.offset, client.offset + length));
    var written = api.send_to(client.socket, length);
    if (written < 0) {
      drop(id);
      return;
    }
    if (written === 0) break;
    sent += written;
    client.offset += written;
    if (client.offset === chunk.length) {
      client.queue.shift();
      client.offset = 0;
    }
  }
  client.ahead -= sent;
  if (client.wake && client.ahead < LOW_BYTES) client.wake();
  if (client.last && !client.queue.length) drop(id);
}

function pump() {
  if (!api) return;
  try {
    for (var socket = api.accept_client(); socket >= 0; socket = api.accept_client()) {
      clients.set(nextId, {
        id: nextId, socket: socket, text: "", asked: false, queue: [], offset: 0, last: false,
        position: 0, end: 0, ahead: 0, left: false, wake: null, upstream: null,
      });
      nextId += 1;
    }
    Array.from(clients).forEach(function (entry) {
      // Answering one connection may have dropped another.
      if (clients.has(entry[0])) serve(entry[0], entry[1]);
    });
  } catch (error) {
    fail(error && error.message ? error.message : error);
    return;
  }
  timer = setTimeout(pump, clients.size ? BUSY_MS : IDLE_MS);
}

function answerDial(message) {
  var socket = api.connect_to(message.kind, message.address, message.port);
  self.postMessage({ type: "dialed", id: message.id, socket: socket });
}

function start() {
  var outcome = 0;
  // The module cannot ask which port it was given, so it picks one and moves on if it is taken.
  for (var i = 0; i < PORT_TRIES && outcome <= 0; i += 1) {
    outcome = api.start_server(20000 + Math.floor(Math.random() * 40000));
  }
  if (outcome <= 0) {
    fail("could not listen, code " + outcome);
    return;
  }
  startDialer();
  self.postMessage({ type: "listening", port: outcome });
  pump();
}

self.onmessage = function (event) {
  var message = event.data || {};
  if (message.type === "start") {
    if (api) start();
    else pendingStart = true;
    return;
  }
  if (message.type === "dial") {
    // This is the dialer. It may be asked before its module has loaded.
    if (api) answerDial(message);
    else pendingDials.push(message);
    return;
  }
  if (!api) return;
  if (message.type === "open") void openFilm(message);
  if (message.type === "close") closeFilm();
};

(function load() {
  var host = typeof tizentvwasm === "undefined" ? null : tizentvwasm.SocketsHostBindings;
  var env = {};
  for (var name in SOCKET_CALLS) {
    // Passed as they are. The set refuses a host binding that is called through JavaScript.
    env[name] = host && host[SOCKET_CALLS[name]];
    if (typeof env[name] !== "function") {
      fail("no socket bindings on this television");
      return;
    }
  }
  fetch(new URL("./stream-socket.wasm", self.location.href))
    .then(function (response) { return response.arrayBuffer(); })
    .then(function (bytes) { return WebAssembly.instantiate(bytes, { env: env }); })
    .then(function (loaded) {
      var exports = loaded.instance.exports;
      exports._initialize();
      exchange = new Uint8Array(exports.memory.buffer, exports.exchange_buffer(), WRITE_MAX);
      api = exports;
      if (pendingStart) start();
      pendingDials.splice(0).forEach(answerDial);
    })
    .catch(function (error) { fail(error && error.message ? error.message : error); });
})();
