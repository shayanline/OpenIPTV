package dev.openiptv.tv

import android.content.res.AssetManager
import android.os.Handler
import android.os.Looper
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.Collections
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import org.json.JSONObject

/** Owns only the management listener. Authentication and commands remain in the shared app. */
internal class AndroidRemoteServer(
    private val assets: AssetManager,
    private val emit: (JSONObject) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val nextRequest = AtomicLong()
    private var wanted: String? = null
    private var foreground = false
    @Volatile private var session: Session? = null

    fun handle(command: JSONObject) {
        val generation = command.optString("generation")
        if (!generation.matches(Regex("[0-9a-f]{32}"))) return
        when (command.optString("action")) {
            "remote:start" -> {
                if (command.optInt("port") != 8_976) return
                if (wanted == generation) return
                stop()
                wanted = generation
                if (foreground) open(generation) else event(generation, "paused")
            }
            "remote:stop" -> {
                if (wanted == generation) stop()
                event(generation, "stopped")
            }
            "remote:response" -> {
                val current = session ?: return
                if (current.generation != generation) return
                val pending = current.pending[command.optLong("id")] ?: return
                val body = command.optString("body").toByteArray(Charsets.UTF_8)
                if (body.size > 2 * 1_024 * 1_024) {
                    pending.complete(Response(503, "text/plain", ByteArray(0)))
                    return
                }
                pending.complete(
                    Response(command.optInt("status"), command.optString("contentType"), body),
                )
            }
        }
    }

    fun resume() {
        foreground = true
        wanted?.let { if (session == null) open(it) }
    }

    fun suspend() {
        foreground = false
        val previous = session
        session = null
        previous?.close()
        wanted?.let { event(it, "paused") }
    }

    fun stop() {
        wanted = null
        val previous = session
        session = null
        previous?.close()
    }

    private fun open(generation: String) {
        val current = Session(generation)
        session = current
        Thread({ current.listen() }, "OpenIPTV-management").apply { isDaemon = true }.start()
    }

    private fun event(generation: String, type: String, message: JSONObject = JSONObject()) {
        emit(message.put("type", "remote").put("generation", generation).put("event", type))
    }

    private data class Response(val status: Int, val contentType: String, val body: ByteArray)

    private class Pending {
        private val ready = CountDownLatch(1)
        @Volatile private var response: Response? = null

        @Synchronized fun complete(value: Response) {
            if (response != null) return
            response = value
            ready.countDown()
        }

        fun await(): Response? = if (ready.await(30, TimeUnit.SECONDS)) response else null
    }

    private inner class Session(val generation: String) {
        private val closed = AtomicBoolean(false)
        private val socketLock = Any()
        @Volatile private var listener: ServerSocket? = null
        private val clients = Collections.newSetFromMap(ConcurrentHashMap<Socket, Boolean>())
        val pending = ConcurrentHashMap<Long, Pending>()
        private val executor = ThreadPoolExecutor(
            4, 4, 30, TimeUnit.SECONDS, ArrayBlockingQueue(4),
            { task -> Thread(task, "OpenIPTV-management-client").apply { isDaemon = true } },
            ThreadPoolExecutor.AbortPolicy(),
        ).apply { allowCoreThreadTimeOut(true) }
        private val deadlines = ScheduledThreadPoolExecutor(1) { task ->
            Thread(task, "OpenIPTV-management-deadline").apply { isDaemon = true }
        }.apply { removeOnCancelPolicy = true }

        private fun publish(type: String, message: JSONObject = JSONObject()) {
            main.post {
                if (session === this && (type == "error" || !closed.get())) {
                    event(generation, type, message)
                }
            }
        }

        fun listen() {
            try {
                val address = Collections.list(NetworkInterface.getNetworkInterfaces())
                    .filter { it.isUp && !it.isLoopback }
                    .sortedBy { if (it.name.startsWith("wlan") || it.name.startsWith("eth")) 0 else 1 }
                    .flatMap { Collections.list(it.inetAddresses) }
                    .filterIsInstance<Inet4Address>()
                    .mapNotNull { it.hostAddress }
                    .firstOrNull { ManagementHttp.privateAddress(it) }
                    ?: throw IllegalStateException("no private TV address")
                val server = synchronized(socketLock) {
                    if (closed.get()) return
                    ServerSocket().also {
                        listener = it
                        it.reuseAddress = true
                        // Peer and Host checks allow private clients and adb forwarding.
                        it.bind(InetSocketAddress(InetAddress.getByName("0.0.0.0"), 8_976), 8)
                    }
                }
                publish("listening", JSONObject().put("address", address).put("port", 8_976))
                while (!closed.get()) {
                    val client = server.accept()
                    val peer = client.inetAddress
                    if (peer !is Inet4Address ||
                        (!peer.isLoopbackAddress && !ManagementHttp.privateAddress(peer.hostAddress.orEmpty()))
                    ) {
                        client.close()
                        continue
                    }
                    clients.add(client)
                    if (closed.get()) {
                        clients.remove(client)
                        client.close()
                        continue
                    }
                    try {
                        val deadline = deadlines.schedule({
                            try { client.close() } catch (_: Exception) { }
                        }, 45, TimeUnit.SECONDS)
                        try {
                            executor.execute {
                                try { serve(client) } finally { deadline.cancel(false) }
                            }
                        } catch (error: RejectedExecutionException) {
                            deadline.cancel(false)
                            throw error
                        }
                    } catch (_: RejectedExecutionException) {
                        clients.remove(client)
                        client.close()
                    }
                }
            } catch (_: Exception) {
                // Native exception messages may contain private addresses or request details.
                if (!closed.get()) {
                    publish(
                        "error",
                        JSONObject().put(
                            "reason",
                            "The local management server could not start. Check the network and port 8976.",
                        ),
                    )
                }
            } finally {
                close()
            }
        }

        private fun serve(client: Socket) {
            try {
                client.soTimeout = 3_000
                val request = ManagementHttp.read(client.getInputStream().buffered())
                val asset = ManagementHttp.assetPath(request.path)
                if (asset != null && request.method == "GET") {
                    val bytes = try {
                        assets.open(asset).use { it.readBytes() }
                    } catch (_: Exception) {
                        throw ManagementHttpError(404)
                    }
                    val contentType = when (asset.substringAfterLast('.')) {
                        "html" -> "text/html; charset=utf-8"
                        "js" -> "text/javascript; charset=utf-8"
                        "css" -> "text/css; charset=utf-8"
                        "svg" -> "image/svg+xml"
                        "png" -> "image/png"
                        "woff2" -> "font/woff2"
                        else -> "application/octet-stream"
                    }
                    ManagementHttp.write(client.getOutputStream(), 200, contentType, bytes)
                } else if (request.path.startsWith("/api/v1/")) {
                    val id = nextRequest.incrementAndGet()
                    val waiting = Pending()
                    pending[id] = waiting
                    try {
                        publish(
                            "request",
                            JSONObject().put("id", id).put("method", request.method)
                                .put("path", request.path).put("headers", JSONObject(request.headers))
                                .put("body", request.body),
                        )
                        val response = waiting.await()
                        if (response == null) {
                            try {
                                ManagementHttp.write(
                                    client.getOutputStream(), 504, "text/plain",
                                    "The app did not respond to the management request.".toByteArray(),
                                )
                            } finally {
                                publish(
                                    "error",
                                    JSONObject().put("reason", "The app did not respond. Reopen Remote access."),
                                )
                                // Do not queue more bridge requests behind an unresponsive renderer.
                                close()
                            }
                            return
                        }
                        ManagementHttp.write(
                            client.getOutputStream(), response.status, response.contentType, response.body,
                        )
                    } finally {
                        pending.remove(id)
                    }
                } else {
                    throw ManagementHttpError(404)
                }
            } catch (error: Exception) {
                val status = when (error) {
                    is ManagementHttpError -> error.status
                    is SocketTimeoutException -> 408
                    else -> 503
                }
                try {
                    ManagementHttp.write(client.getOutputStream(), status, "text/plain", "The request is unavailable.".toByteArray())
                } catch (_: Exception) {
                    // A closed or disconnected client needs no further response.
                }
            } finally {
                clients.remove(client)
                try { client.close() } catch (_: Exception) { }
            }
        }

        fun close() {
            if (!closed.compareAndSet(false, true)) return
            synchronized(socketLock) {
                try { listener?.close() } catch (_: Exception) { }
            }
            for (request in pending.values) request.complete(Response(503, "text/plain", ByteArray(0)))
            for (client in clients) {
                try { client.close() } catch (_: Exception) { }
            }
            executor.shutdownNow()
            deadlines.shutdownNow()
        }
    }
}
