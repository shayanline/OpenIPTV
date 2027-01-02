package dev.openiptv.tv

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.net.ServerSocket
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import okhttp3.Cookie
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith

@OptIn(UnstableApi::class)
@RunWith(AndroidJUnit4::class)
class KodiHttpTest {
    private class Endpoint(private val response: () -> String) : AutoCloseable {
        private val server = ServerSocket(0)
        val url = "http://127.0.0.1:${server.localPort}/media"
        val requests = LinkedBlockingQueue<Map<String, String>>()
        private val worker = Thread {
            while (!server.isClosed) {
                val socket = try { server.accept() } catch (_: java.io.IOException) { break }
                try { socket.use {
                    it.soTimeout = 5000
                    val reader = it.getInputStream().bufferedReader()
                    reader.readLine()
                    val headers = mutableMapOf<String, String>()
                    while (true) {
                        val line = reader.readLine() ?: break
                        if (line.isEmpty()) break
                        val split = line.indexOf(':')
                        if (split > 0) headers[line.substring(0, split).lowercase()] = line.substring(split + 1).trim()
                    }
                    requests.put(headers)
                    it.getOutputStream().write(response().toByteArray(Charsets.US_ASCII))
                } } catch (_: IOException) { }
            }
        }.apply { isDaemon = true; start() }
        override fun close() {
            server.close()
            worker.join(6000)
        }
    }

    private fun read(http: KodiHttp, url: String, headers: Map<String, String> = emptyMap()) {
        val source = http.factory(headers).createDataSource()
        try {
            source.open(DataSpec.Builder().setUri(url).build())
            val buffer = ByteArray(1024)
            while (source.read(buffer, 0, buffer.size) != C.RESULT_END_OF_INPUT) Unit
        } finally {
            source.close()
        }
    }

    @Test
    fun cookieMatchingHonorsPathTlsExpiryAndTheStorageBound() {
        val jar = KodiCookieJar()
        val url = "https://stream.invalid/media/one".toHttpUrl()
        val cookie = Cookie.Builder().name("session").value("synthetic")
            .hostOnlyDomain("stream.invalid").path("/media").secure().build()
        jar.saveFromResponse(url, listOf(cookie))
        assertEquals(listOf(cookie), jar.loadForRequest(url))
        assertTrue(jar.loadForRequest("http://stream.invalid/media/one".toHttpUrl()).isEmpty())
        assertTrue(jar.loadForRequest("https://stream.invalid/other".toHttpUrl()).isEmpty())
        assertTrue(jar.loadForRequest("https://other.invalid/media/one".toHttpUrl()).isEmpty())
        jar.saveFromResponse(url, listOf(Cookie.Builder().name("session").value("synthetic")
            .hostOnlyDomain("stream.invalid").path("/media").secure().expiresAt(1).build()))
        assertTrue(jar.loadForRequest(url).isEmpty())
        for (index in 0..100) jar.saveFromResponse(url, listOf(
            Cookie.Builder().name("item$index").value("synthetic").hostOnlyDomain("stream.invalid").path("/").build(),
        ))
        assertEquals(64, jar.loadForRequest(url).size)
        jar.clear()
        assertTrue(jar.loadForRequest(url).isEmpty())
    }

    @Test
    fun cookiesDoNotEscapeTheirConfiguredPlaybackSession() {
        Endpoint { "HTTP/1.1 200 OK\r\nContent-Length: 1\r\nSet-Cookie: session=synthetic; Path=/; HttpOnly\r\nConnection: close\r\n\r\nx" }.use { server ->
            val first = KodiHttp(JSONObject().put("internalCookies", true))
            try {
                read(first, server.url)
                assertNull(server.requests.poll(2, TimeUnit.SECONDS)?.get("cookie"))
                read(first, server.url)
                assertEquals("session=synthetic", server.requests.poll(2, TimeUnit.SECONDS)?.get("cookie"))
            } finally {
                first.close()
            }
            val next = KodiHttp(JSONObject().put("internalCookies", true))
            try {
                read(next, server.url)
                assertNull(server.requests.poll(2, TimeUnit.SECONDS)?.get("cookie"))
            } finally {
                next.close()
            }
        }
    }

    @Test
    fun redirectedRequestsCannotCarryConfiguredCredentialsToAnotherOrigin() {
        Endpoint { "HTTP/1.1 200 OK\r\nContent-Length: 1\r\nConnection: close\r\n\r\nx" }.use { target ->
            Endpoint { "HTTP/1.1 302 Found\r\nLocation: ${target.url}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n" }.use { initial ->
                val http = KodiHttp(JSONObject())
                try {
                    read(http, initial.url, mapOf(
                        "authorization" to "Bearer synthetic", "cookie" to "explicit=synthetic",
                        "x-provider-token" to "synthetic",
                    ))
                    assertEquals("Bearer synthetic", initial.requests.poll(2, TimeUnit.SECONDS)?.get("authorization"))
                    val redirected = target.requests.poll(2, TimeUnit.SECONDS)
                    assertTrue(redirected != null)
                    assertNull(redirected?.get("authorization"))
                    assertNull(redirected?.get("cookie"))
                    assertNull(redirected?.get("x-provider-token"))
                } finally {
                    http.close()
                }
            }
        }
    }

    @Test
    fun encodingControlRemovesTheManagedRequestHeader() {
        Endpoint { "HTTP/1.1 200 OK\r\nContent-Length: 1\r\nConnection: close\r\n\r\nx" }.use { server ->
            val http = KodiHttp(JSONObject().put("disableAcceptEncoding", true))
            try {
                read(http, server.url)
                val request = server.requests.poll(2, TimeUnit.SECONDS)
                assertTrue(request != null)
                assertNull(request?.get("accept-encoding"))
            } finally {
                http.close()
            }
        }
    }

    @Test
    fun closingPlaybackCancelsABodyAfterResponseHeadersHaveCompleted() {
        val listener = ServerSocket(0)
        val release = CountDownLatch(1)
        val worker = Thread {
            try {
                listener.accept().use { socket ->
                    socket.soTimeout = 5000
                    val reader = socket.getInputStream().bufferedReader()
                    while (reader.readLine()?.isNotEmpty() == true) Unit
                    socket.getOutputStream().write(
                        "HTTP/1.1 200 OK\r\nContent-Length: 1024\r\nConnection: close\r\n\r\n"
                            .toByteArray(Charsets.US_ASCII),
                    )
                    socket.getOutputStream().flush()
                    release.await(30, TimeUnit.SECONDS)
                }
            } catch (_: IOException) { }
        }.apply { isDaemon = true; start() }
        val http = KodiHttp(JSONObject())
        val source = http.factory(emptyMap()).createDataSource()
        val executor = Executors.newSingleThreadExecutor()
        try {
            source.open(DataSpec.Builder().setUri("http://127.0.0.1:${listener.localPort}/slow").build())
            Endpoint { "HTTP/1.1 200 OK\r\nContent-Length: 1\r\nConnection: close\r\n\r\nx" }.use {
                read(http, it.url)
            }
            val pending = executor.submit<Int> { source.read(ByteArray(1), 0, 1) }
            http.close()
            val error = assertThrows(ExecutionException::class.java) { pending.get(3, TimeUnit.SECONDS) }
            assertTrue(error.cause is IOException)
        } finally {
            http.close()
            source.close()
            release.countDown()
            listener.close()
            worker.join(6000)
            executor.shutdownNow()
        }
    }
}
