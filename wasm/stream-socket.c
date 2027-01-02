/*
 * The smallest loopback socket that can carry a film to the set's own player.
 *
 * services/streamBooster fetches a title and decides what to send. This only moves bytes, because
 * the television allows its socket bindings to be called from WebAssembly and nowhere else.
 *
 * Nothing here blocks. Every call polls first and writes at most WRITE_MAX, which a socket that
 * reports itself writable always has room for, so one player that stops reading cannot hold the
 * worker's event loop.
 */
#include <emscripten.h>
#include <errno.h>
#include <netinet/in.h>
#include <poll.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/types.h>

#define IMPORT(name) __attribute__((import_module("env"), import_name(name)))
extern int host_socket(int, int, int) IMPORT("__wasm_socket");
extern int host_bind(int, const struct sockaddr *, socklen_t) IMPORT("__wasm_bind");
extern int host_connect(int, const struct sockaddr *, socklen_t) IMPORT("__wasm_connect");
extern int host_listen(int, int) IMPORT("__wasm_listen");
/* Samsung passes the address capacity and output length separately, followed by flags. */
extern int host_accept(int, void *, socklen_t, socklen_t *, int) IMPORT("__wasm_accept");
extern int host_close(int) IMPORT("__wasm_close");
extern ssize_t host_recv(int, void *, size_t, int) IMPORT("__wasm_recv");
extern ssize_t host_send(int, const void *, size_t, int) IMPORT("__wasm_send");
extern int host_poll(struct pollfd *, nfds_t, int) IMPORT("__wasm_poll");
extern int host_setsockopt(int, int, int, const void *, socklen_t) IMPORT("__wasm_setsockopt");

#define WRITE_MAX 16384

static char exchange[WRITE_MAX];
static int listening = -1;

static int ready(int socket, short events) {
  struct pollfd waiting = { socket, events, 0 };
  return host_poll(&waiting, 1, 0) > 0;
}

/** Where JavaScript leaves bytes to send and finds bytes received. */
EMSCRIPTEN_KEEPALIVE
char *exchange_buffer(void) {
  return exchange;
}

EMSCRIPTEN_KEEPALIVE
void stop_server(void) {
  if (listening >= 0) host_close(listening);
  listening = -1;
}

/** Listen on loopback only. This must never be reachable from the network. */
EMSCRIPTEN_KEEPALIVE
int start_server(int port) {
  if (listening >= 0 || port <= 0 || port > 65535) return -1;
  listening = host_socket(AF_INET, SOCK_STREAM, 0);
  if (listening < 0) return -2;

  int on = 1;
  host_setsockopt(listening, SOL_SOCKET, SO_REUSEADDR, &on, sizeof(on));

  struct sockaddr_in address;
  memset(&address, 0, sizeof(address));
  address.sin_family = AF_INET;
  address.sin_port = (unsigned short)(((unsigned short)port >> 8) | ((unsigned short)port << 8));
  address.sin_addr.s_addr = 0x0100007f; /* 127.0.0.1, in network order */
  if (host_bind(listening, (struct sockaddr *)&address, sizeof(address)) < 0) {
    stop_server();
    return -3;
  }
  if (host_listen(listening, 8) < 0) {
    stop_server();
    return -4;
  }
  return port;
}

/**
 * Connect to an IPv4 address, packed as it lies in memory, and answer the socket or a negative code.
 * This is the one call that can block, so it is left to a worker of its own.
 */
EMSCRIPTEN_KEEPALIVE
int connect_to(int kind, unsigned int address, int port) {
  int created = host_socket(AF_INET, kind, 0);
  if (created < 0) return -1;
  struct sockaddr_in target;
  memset(&target, 0, sizeof(target));
  target.sin_family = AF_INET;
  target.sin_port = (unsigned short)(((unsigned short)port >> 8) | ((unsigned short)port << 8));
  target.sin_addr.s_addr = address;
  if (host_connect(created, (struct sockaddr *)&target, sizeof(target)) < 0) {
    host_close(created);
    return -2;
  }
  return created;
}

/** A new connection, or -1 when nobody is waiting. */
EMSCRIPTEN_KEEPALIVE
int accept_client(void) {
  if (listening < 0 || !ready(listening, POLLIN)) return -1;
  return host_accept(listening, NULL, 0, NULL, 0);
}

/** Bytes left in the exchange buffer, 0 for nothing yet, -1 once the player has hung up. */
EMSCRIPTEN_KEEPALIVE
int receive_from(int client) {
  if (!ready(client, POLLIN)) return 0;
  ssize_t received = host_recv(client, exchange, sizeof(exchange), 0);
  if (received == -EINTR || received == -EAGAIN) return 0;
  return received > 0 ? (int)received : -1;
}

/** Bytes taken from the exchange buffer, 0 while the player is not reading, -1 once it has gone. */
EMSCRIPTEN_KEEPALIVE
int send_to(int client, int length) {
  if (length <= 0 || length > WRITE_MAX) return -1;
  if (!ready(client, POLLOUT)) return 0;
  ssize_t written = host_send(client, exchange, (size_t)length, 0);
  if (written == -EINTR || written == -EAGAIN) return 0;
  return written > 0 ? (int)written : -1;
}

EMSCRIPTEN_KEEPALIVE
void close_client(int client) {
  host_close(client);
}
