package dev.openiptv.tv

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.Locale

internal class ManagementHttpError(val status: Int) : IOException()

internal object ManagementHttp {
    private const val HEADER_MAX = 8_192
    private const val BODY_MAX = 65_536

    data class Request(
        val method: String,
        val path: String,
        val headers: Map<String, String>,
        val body: String,
    )

    fun privateAddress(address: String): Boolean {
        val parts = address.split(".")
        if (parts.size != 4 || parts.any { !it.matches(Regex("[0-9]{1,3}")) }) return false
        val bytes = parts.map { it.toInt() }
        if (bytes.any { it !in 0..255 }) return false
        return bytes[0] == 10 ||
            (bytes[0] == 172 && bytes[1] in 16..31) ||
            (bytes[0] == 192 && bytes[1] == 168)
    }

    fun read(input: InputStream): Request {
        val header = ByteArrayOutputStream()
        var tail = 0
        while (true) {
            val byte = input.read()
            if (byte < 0) throw ManagementHttpError(400)
            header.write(byte)
            if (header.size() > HEADER_MAX) throw ManagementHttpError(431)
            tail = (tail shl 8) or byte
            if (tail == 0x0d0a0d0a) break
        }
        if (header.toByteArray().any { it < 0 }) throw ManagementHttpError(400)
        val lines = header.toString("US-ASCII").removeSuffix("\r\n\r\n").split("\r\n")
        val first = lines.first().split(" ")
        if (first.size != 3 || first[2] !in setOf("HTTP/1.0", "HTTP/1.1")) {
            throw ManagementHttpError(400)
        }
        val (method, target) = first
        if (method !in setOf("GET", "POST")) throw ManagementHttpError(405)
        if (target.length > 2_048 || !target.startsWith("/") || target.startsWith("//") ||
            target.any { it.code !in 33..126 || it == '#' }
        ) throw ManagementHttpError(400)
        val headers = linkedMapOf<String, String>()
        for (line in lines.drop(1)) {
            val split = line.indexOf(':')
            if (split <= 0) throw ManagementHttpError(400)
            val key = line.substring(0, split).lowercase(Locale.ROOT)
            val value = line.substring(split + 1).trim(' ', '\t')
            if (!key.matches(Regex("[!#$%&'*+.^_`|~0-9a-z-]+")) ||
                value.any { it != '\t' && it.code !in 32..126 } || headers.containsKey(key)
            ) throw ManagementHttpError(400)
            headers[key] = value
        }
        if (headers.containsKey("transfer-encoding") || headers.containsKey("expect")) {
            throw ManagementHttpError(400)
        }
        val host = headers["host"]?.lowercase(Locale.ROOT) ?: throw ManagementHttpError(400)
        val authority = Regex("^(localhost|[0-9.]+)(?::([0-9]{1,5}))?$").matchEntire(host)
            ?: throw ManagementHttpError(403)
        val address = authority.groupValues[1]
        val port = authority.groupValues[2].ifEmpty { "80" }.toInt()
        if ((address != "localhost" && address != "127.0.0.1" && !privateAddress(address)) ||
            port !in 1..65_535
        ) throw ManagementHttpError(403)
        val origin = headers["origin"]
        if (origin != null && origin.lowercase(Locale.ROOT) != "http://$host") {
            throw ManagementHttpError(403)
        }
        val lengthText = headers["content-length"] ?: "0"
        if (!lengthText.matches(Regex("[0-9]{1,6}"))) throw ManagementHttpError(400)
        val length = lengthText.toInt()
        if (length > BODY_MAX) throw ManagementHttpError(413)
        if (method == "GET" && length != 0) throw ManagementHttpError(400)
        val body = ByteArray(length)
        var offset = 0
        while (offset < length) {
            val count = input.read(body, offset, length - offset)
            if (count <= 0) throw ManagementHttpError(400)
            offset += count
        }
        val text = try {
            Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(body)).toString()
        } catch (_: Exception) {
            throw ManagementHttpError(400)
        }
        return Request(method, target, headers, text)
    }

    fun assetPath(target: String): String? {
        val path = target.substringBefore('?')
        return when {
            path == "/" || path == "/remote/" || path == "/remote/index.html" -> "web/remote/index.html"
            path == "/remote.css" -> "web/remote/remote.css"
            path == "/remote.js" -> "web/remote/remote.js"
            path == "/icon.svg" -> "web/icon.svg"
            path == "/fonts/fonts.css" -> "web/fonts/fonts.css"
            path.matches(Regex("/remote/[A-Za-z0-9_-]+\\.(css|js|svg|png)")) -> "web$path"
            path.matches(Regex("/fonts/[A-Za-z0-9_.-]+\\.woff2")) -> "web$path"
            else -> null
        }
    }

    fun write(output: OutputStream, status: Int, contentType: String, body: ByteArray) {
        if (status !in 200..599 || contentType.any { it.code !in 32..126 }) {
            throw ManagementHttpError(500)
        }
        val header = "HTTP/1.1 $status Response\r\n" +
            "Content-Type: $contentType\r\nContent-Length: ${body.size}\r\n" +
            "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n" +
            "Referrer-Policy: no-referrer\r\nConnection: close\r\n\r\n"
        output.write(header.toByteArray(Charsets.US_ASCII))
        output.write(body)
        output.flush()
    }
}
