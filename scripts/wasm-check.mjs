#!/usr/bin/env node
/**
 * Check the committed WebAssembly module without the toolchain that built it.
 *
 * `public/wasm/manifest-socket.wasm` needs Samsung's own fork of Emscripten, which cannot be
 * installed in CI, so the module and its glue are committed and this stands in for a rebuild. It
 * proves three things, each of which has been wrong at some point:
 *
 * The module is valid WebAssembly and the browser will compile it, which catches a truncated or
 * corrupted binary from a bad merge or a checkout without the binary attribute.
 *
 * The four C functions the application calls are still exported. The wasm's own export names are
 * single letters, because the build minifies them, so this reads the glue where the real names live.
 *
 * Every socket function the glue asks the host for is supplied by the worker. This is the one that
 * matters. Samsung's SDK maps those calls onto `tizentvwasm.SocketsHostBindings` itself, but only
 * links the mapping under conditions this build does not meet, so the glue emits bare `__wasm_*`
 * globals and the worker defines them. When they last disagreed the module died on the television
 * with `ReferenceError: __wasm_accept is not defined`, and nothing on a laptop noticed.
 *
 * Run by CI and by `npm run wasm:check`. Exits 1 with a plain sentence about what is wrong.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const GLUE = "public/wasm/manifest-socket.js";
const WORKER = "public/wasm/manifest-socket.worker.js";
const MODULE = "public/wasm/manifest-socket.wasm";
const SOURCE = "wasm/manifest-socket.c";
const MANAGEMENT_GLUE = "public/wasm/management-socket.js";
const MANAGEMENT_WORKER = "public/wasm/management-socket.worker.js";
const MANAGEMENT_MODULE = "public/wasm/management-socket.wasm";
const MANAGEMENT_SOURCE = "wasm/management-socket.c";
const STREAM_WORKER = "public/wasm/stream-socket.worker.js";
const STREAM_MODULE = "public/wasm/stream-socket.wasm";
const STREAM_SOURCE = "wasm/stream-socket.c";
const SUMS = "wasm/checksums.txt";

/**
 * Rewrite the checksums, header and all, when the module has been deliberately rebuilt.
 *
 * Here rather than as a shell one liner in package.json, which is how it was first written and how
 * it broke: `npm run` prints two lines of its own before the command's output, and redirecting that
 * into the file left npm's banner in the middle of it, which shasum then reported as malformed lines
 * while still checking the four real ones.
 */
const HEADER = `# What the committed WebAssembly modules were built from, so changes cannot drift apart.
#
# The compatibility module needs Samsung's Emscripten fork, while the management and
# stream modules import the same socket ABI directly. The built files are committed because CI does not rebuild them.
# Editing C without rebuilding, or replacing a binary without its source, fails this check.
#
# The build recipes are in docs/testing.md.
# Regenerate with: npm run wasm:sums
`;

if (process.argv.includes("--write")) {
  const lines = [
    SOURCE,
    GLUE,
    MODULE,
    WORKER,
    MANAGEMENT_SOURCE,
    MANAGEMENT_GLUE,
    MANAGEMENT_MODULE,
    MANAGEMENT_WORKER,
    STREAM_SOURCE,
    STREAM_MODULE,
    STREAM_WORKER,
  ].map((file) => {
    const digest = createHash("sha256").update(readFileSync(file)).digest("hex");
    return `${digest}  ${file}`;
  });
  writeFileSync(SUMS, `${HEADER}${lines.join("\n")}\n`);
  console.log(`Recorded ${lines.length} checksums in ${SUMS}.`);
  process.exit(0);
}

/** The C the application drives through cwrap, from services/repair by way of the worker. */
const REQUIRED_EXPORTS = ["_set_manifest", "_start_server", "_serve_once", "_stop_server"];

/**
 * Emscripten's own name for the module's static constructor call.
 *
 * It looks exactly like the socket bindings and is nothing like them: it is exported by the wasm
 * rather than asked of the host, so the worker neither defines it nor should.
 */
const NOT_A_HOST_BINDING = new Set(["__wasm_call_ctors"]);

const complaints = [];
const glue = readFileSync(GLUE, "utf8");
const worker = readFileSync(WORKER, "utf8");

const module_ = readFileSync(MODULE);
try {
  await WebAssembly.compile(module_);
} catch (error) {
  complaints.push(`${MODULE} is not something a browser will compile: ${error.message}`);
}

const managementModule = readFileSync(MANAGEMENT_MODULE);
let compiledManagement;
try {
  compiledManagement = await WebAssembly.compile(managementModule);
} catch (error) {
  complaints.push(
    `${MANAGEMENT_MODULE} is not something a browser will compile: ${error.message}`,
  );
}

for (const name of REQUIRED_EXPORTS) {
  if (!glue.includes(name)) complaints.push(`${GLUE} no longer exports ${name}`);
}

const asked = new Set(
  [...glue.matchAll(/__wasm_[a-z_]+/g)]
    .map(([name]) => name)
    .filter((n) => !NOT_A_HOST_BINDING.has(n)),
);
const supplied = new Set(
  [...worker.matchAll(/__wasm_[a-z_]+:/g)].map(([match]) => match.slice(0, -1)),
);

for (const name of asked) {
  if (!supplied.has(name)) {
    complaints.push(`${GLUE} asks the host for ${name} and ${WORKER} does not supply it`);
  }
}
for (const name of supplied) {
  // Not a failure. A binding nothing asks for is dead weight rather than a fault, and saying so is
  // cheaper than someone later wondering whether it is load bearing.
  if (!asked.has(name))
    console.log(`  note: ${WORKER} supplies ${name}, which the module never asks for`);
}

let compiledStream;
try {
  compiledStream = await WebAssembly.compile(readFileSync(STREAM_MODULE));
} catch (error) {
  complaints.push(`${STREAM_MODULE} is not something a browser will compile: ${error.message}`);
}
if (compiledStream) {
  const streamWorker = readFileSync(STREAM_WORKER, "utf8");
  for (const { name } of WebAssembly.Module.imports(compiledStream)) {
    if (!streamWorker.includes(`${name}:`))
      complaints.push(
        `${STREAM_MODULE} asks the host for ${name} and ${STREAM_WORKER} does not supply it`,
      );
  }
  const exported = new Set(WebAssembly.Module.exports(compiledStream).map(({ name }) => name));
  for (const [, name] of streamWorker.matchAll(/(?:api|exports)\.(\w+)\(/g)) {
    if (!exported.has(name)) complaints.push(`${STREAM_MODULE} no longer exports ${name}`);
  }
}

const managementExports = new Set(
  compiledManagement
    ? WebAssembly.Module.exports(compiledManagement).map(({ name }) => name)
    : [],
);
const requiredManagementExports = [
  "start_server",
  "receive_request",
  "request_text",
  "send_response",
  "stop_server",
];
for (const name of requiredManagementExports) {
  if (!managementExports.has(name))
    complaints.push(`${MANAGEMENT_MODULE} no longer exports ${name}`);
}
const managementAsked = new Set(
  compiledManagement
    ? WebAssembly.Module.imports(compiledManagement)
        .map(({ name }) => name)
        .filter((name) => name.startsWith("__wasm_"))
    : [],
);
const managementWorker = readFileSync(MANAGEMENT_WORKER, "utf8");
const managementSupplied = new Set(
  [...managementWorker.matchAll(/__wasm_[a-z_]+:/g)].map(([match]) => match.slice(0, -1)),
);
for (const name of managementAsked) {
  if (!managementSupplied.has(name)) {
    complaints.push(
      `${MANAGEMENT_MODULE} asks the host for ${name} and ${MANAGEMENT_WORKER} does not supply it`,
    );
  }
}

if (compiledManagement) {
  // socket_host.h defines the firmware ABI, which is not always the POSIX C signature.
  const signatures = [
    ["__wasm_socket", 3],
    ["__wasm_setsockopt", 5],
    ["__wasm_bind", 3],
    ["__wasm_listen", 2],
    ["__wasm_close", 1],
    ["__wasm_poll", 3],
    ["__wasm_accept", 5],
    ["__wasm_connect", 3],
    ["__wasm_recv", 4],
    ["__wasm_send", 4],
  ];
  const leb = (value) => {
    const bytes = [];
    do {
      const next = value & 127;
      value >>>= 7;
      bytes.push(next | (value ? 128 : 0));
    } while (value);
    return bytes;
  };
  const section = (id, bytes) => [id, ...leb(bytes.length), ...bytes];
  const count = signatures.length;
  // Typed Wasm exports enforce link signatures. Plain JavaScript mocks cannot do that.
  const types = signatures.flatMap(([, arity]) => [
    96,
    arity,
    ...Array(arity).fill(127),
    1,
    127,
  ]);
  const exports = signatures.flatMap(([name], index) => [
    ...leb(name.length),
    ...new TextEncoder().encode(name),
    0,
    index,
  ]);
  const fixture = new Uint8Array([
    0,
    97,
    115,
    109,
    1,
    0,
    0,
    0,
    ...section(1, [count, ...types]),
    ...section(3, [count, ...signatures.map((_, index) => index)]),
    ...section(7, [count, ...exports]),
    ...section(10, [count, ...signatures.flatMap(() => [4, 0, 65, 0, 11])]),
  ]);
  const env = new WebAssembly.Instance(new WebAssembly.Module(fixture)).exports;
  for (const [file, compiled] of [
    [MANAGEMENT_MODULE, compiledManagement],
    [STREAM_MODULE, compiledStream],
  ]) {
    if (!compiled) continue;
    try {
      new WebAssembly.Instance(compiled, { env });
    } catch (error) {
      complaints.push(`${file} does not link against Samsung's socket ABI: ${error.message}`);
    }
  }
}

if (complaints.length) {
  console.error("The committed WebAssembly does not hold together:\n");
  for (const complaint of complaints) console.error(`  ${complaint}`);
  console.error(
    "\nRebuild it with the recipe in docs/testing.md, or restore the committed files.",
  );
  process.exit(1);
}

console.log(
  `WebAssembly is consistent: ${module_.length + managementModule.length} bytes compile, ` +
    `${REQUIRED_EXPORTS.length + requiredManagementExports.length} exports present, ` +
    `${asked.size + managementAsked.size} host socket functions asked for and all supplied.`,
);
