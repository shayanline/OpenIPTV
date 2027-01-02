package dev.openiptv.tv

import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import java.util.concurrent.TimeUnit
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.io.IOException
import okhttp3.Call
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.EventListener
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import org.json.JSONObject

internal class KodiCookieJar : CookieJar {
    private val values = mutableListOf<Cookie>()

    @Synchronized
    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        val now = System.currentTimeMillis()
        values.removeAll { it.expiresAt <= now }
        for (cookie in cookies) {
            values.removeAll { it.name == cookie.name && it.domain == cookie.domain && it.path == cookie.path }
            if (cookie.expiresAt > now && cookie.toString().length <= 8192) values.add(cookie)
            while (values.size > 64) values.removeAt(0)
        }
    }

    @Synchronized
    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        values.removeAll { it.expiresAt <= System.currentTimeMillis() }
        return values.filter { it.matches(url) }
    }

    @Synchronized
    fun clear() = values.clear()
}

@OptIn(UnstableApi::class)
internal class KodiHttp(private val options: JSONObject) {
    private val jar = if (options.optBoolean("internalCookies")) KodiCookieJar() else null
    private val calls = ConcurrentHashMap.newKeySet<Call>()
    private val closed = AtomicBoolean()
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .followSslRedirects(false)
        .cookieJar(jar ?: CookieJar.NO_COOKIES)
        .eventListener(object : EventListener() {
            override fun callStart(call: Call) {
                calls.add(call)
                if (closed.get()) call.cancel()
            }
            override fun callEnd(call: Call) { calls.remove(call) }
            override fun callFailed(call: Call, error: IOException) { calls.remove(call) }
        })
        .build()

    fun factory(headers: Map<String, String>): HttpDataSource.Factory {
        val scoped = client.newBuilder().addNetworkInterceptor { chain ->
            val request = chain.request()
            val initial = chain.call().request().url
            val target = request.url
            val builder = request.newBuilder()
            if (initial.scheme != target.scheme || initial.host != target.host || initial.port != target.port) {
                // A redirect does not grant another origin access to provider credentials.
                headers.keys.forEach(builder::removeHeader)
                if (headers.keys.any { it.equals("cookie", true) }) {
                    val cookies = jar?.loadForRequest(target).orEmpty()
                    if (cookies.isNotEmpty())
                        builder.header("Cookie", cookies.joinToString("; ") { "${it.name}=${it.value}" })
                }
            }
            if (options.optBoolean("disableAcceptEncoding")) builder.removeHeader("Accept-Encoding")
            chain.proceed(builder.build())
        }.build()
        return OkHttpDataSource.Factory(scoped)
            .setUserAgent(headers["user-agent"] ?: "OpenIPTV/${BuildConfig.VERSION_NAME}")
            .setDefaultRequestProperties(headers)
    }

    fun close() {
        closed.set(true)
        calls.forEach(Call::cancel)
        calls.clear()
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
        client.dispatcher.executorService.shutdown()
        jar?.clear()
    }
}
