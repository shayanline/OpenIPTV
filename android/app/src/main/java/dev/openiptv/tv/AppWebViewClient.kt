package dev.openiptv.tv

import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.io.FilterInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.GZIPInputStream

internal const val APP_ORIGIN = "https://appassets.androidplatform.net"
internal const val APP_PAGE = "$APP_ORIGIN/assets/web/index.html"

internal fun isAppOrigin(uri: Uri): Boolean =
    uri.scheme.equals("https", ignoreCase = true) &&
        uri.host.equals("appassets.androidplatform.net", ignoreCase = true) &&
        (uri.port == -1 || uri.port == 443)

internal fun isNetworkAddress(uri: Uri): Boolean =
    uri.scheme?.lowercase() in setOf("http", "https") && !uri.host.isNullOrEmpty() &&
        !isAppOrigin(uri)

/** The page never navigates to providers. Their bytes are available only as resources. */
internal class AppWebViewClient(private val assets: WebViewAssetLoader) : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
        request.url.toString() != APP_PAGE

    override fun shouldInterceptRequest(
        view: WebView,
        request: WebResourceRequest,
    ): WebResourceResponse {
        if (!isAppOrigin(request.url)) return failure(403)
        if (request.method != "GET") return failure(405)
        if (request.url.path == "/network" && !request.isForMainFrame) {
            val address = request.url.getQueryParameter("url") ?: return failure(400)
            return fetch(address)
        }
        val response = assets.shouldInterceptRequest(request.url) ?: return failure(404)
        response.responseHeaders = (response.responseHeaders ?: emptyMap()) + mapOf(
            "Content-Security-Policy" to
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
                "img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; " +
                "object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'",
            "X-Content-Type-Options" to "nosniff",
        )
        return response
    }

    private fun fetch(address: String): WebResourceResponse {
        var connection: HttpURLConnection? = null
        try {
            var next = address
            repeat(10) {
                if (!isNetworkAddress(Uri.parse(next))) return failure(400)
                val current = URL(next).openConnection() as HttpURLConnection
                connection = current
                current.instanceFollowRedirects = false
                current.connectTimeout = 15_000
                current.readTimeout = 30_000
                current.useCaches = false
                current.setRequestProperty("User-Agent", "OpenIPTV/${BuildConfig.VERSION_NAME}")
                current.setRequestProperty("Accept-Encoding", "identity")
                val status = current.responseCode
                if (status in listOf(301, 302, 303, 307, 308)) {
                    val location = current.getHeaderField("Location") ?: return failure(502)
                    next = URL(URL(next), location).toString()
                    current.disconnect()
                    connection = null
                } else {
                    if (status !in 200..599 || status in 300..399) return failure(502)
                    val raw = if (status >= 400) current.errorStream else current.inputStream
                    val body = raw ?: ByteArrayInputStream(ByteArray(0))
                    val decoded = if (current.contentEncoding == "gzip") GZIPInputStream(body) else body
                    val stream = object : FilterInputStream(decoded) {
                        override fun close() {
                            try {
                                super.close()
                            } finally {
                                current.disconnect()
                            }
                        }
                    }
                    val contentType = current.contentType ?: "application/octet-stream"
                    val headers = mutableMapOf(
                        "Cache-Control" to "no-store",
                        "X-Content-Type-Options" to "nosniff",
                    )
                    current.getHeaderField("Retry-After")?.let { headers["Retry-After"] = it }
                    val response = WebResourceResponse(
                        contentType.substringBefore(';'),
                        Regex("charset=([^; ]+)", RegexOption.IGNORE_CASE)
                            .find(contentType)?.groupValues?.get(1),
                        status,
                        "Provider response",
                        headers,
                        stream,
                    )
                    connection = null // WebView now owns the stream and its connection.
                    return response
                }
            }
        } catch (_: Exception) {
            // Provider URLs can contain credentials, so exception messages must not reach logs.
        } finally {
            connection?.disconnect()
        }
        return failure(502)
    }

    private fun failure(status: Int): WebResourceResponse =
        WebResourceResponse(
            "text/plain",
            "UTF-8",
            status,
            "Request unavailable",
            mapOf("Cache-Control" to "no-store"),
            ByteArrayInputStream("The resource could not be loaded.".toByteArray()),
        )
}
