package dev.openiptv.tv

import android.net.Uri
import android.util.Base64
import java.io.StringReader
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.ArrayDeque
import javax.xml.parsers.DocumentBuilderFactory
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import org.w3c.dom.Element
import org.xml.sax.InputSource
import org.xml.sax.SAXException
import org.xml.sax.SAXParseException
import org.xml.sax.helpers.DefaultHandler

internal data class KodiLicenseContext(
    val challenge: ByteArray,
    val sessionId: ByteArray? = null,
    val keyId: ByteArray? = null,
    val initData: ByteArray? = null,
)

private const val MAX_LICENSE_BYTES = 2 * 1024 * 1024
private val BINARY = Charsets.ISO_8859_1

private fun licenseUnsupported(): Nothing = throw KodiPlaybackException("KODI_CONFIG_UNSUPPORTED")

private fun bounded(value: String): String {
    if (value.length > MAX_LICENSE_BYTES) licenseUnsupported()
    return value
}

private fun decodeLicenseBase64(value: String): String {
    val text = value.replace(Regex("\\s"), "")
    if (text.length > MAX_LICENSE_BYTES * 2 || !Regex("[a-zA-Z0-9+/_-]*={0,2}").matches(text))
        licenseUnsupported()
    return try {
        bounded(Base64.decode(text.replace('-', '+').replace('_', '/'), Base64.DEFAULT).toString(BINARY))
    } catch (_: IllegalArgumentException) {
        licenseUnsupported()
    }
}

private fun licensePlaceholder(name: String, context: KodiLicenseContext): String {
    val (source, format) = name.split('-', limit = 2)
    val value = when (source) {
        "CHA" -> context.challenge
        "SID" -> context.sessionId
        "KID" -> context.keyId
        "PSSH" -> context.initData
        else -> null
    } ?: licenseUnsupported()
    if (value.size > MAX_LICENSE_BYTES) licenseUnsupported()
    return when (format) {
        "RAW" -> value.toString(BINARY)
        "B64" -> Base64.encodeToString(value, Base64.NO_WRAP)
        "B64U" -> Uri.encode(Base64.encodeToString(value, Base64.NO_WRAP))
        "DEC" -> value.joinToString(",") { (it.toInt() and 255).toString() }
        "HEX" -> value.joinToString("") { "%02x".format(it.toInt() and 255) }
        "UUID" -> {
            if (value.size != 16) licenseUnsupported()
            val bytes = ByteBuffer.wrap(value)
            java.util.UUID(bytes.long, bytes.long).toString()
        }
        "MD5" -> {
            if (source != "CHA") licenseUnsupported()
            MessageDigest.getInstance("MD5").digest(value)
                .joinToString("") { "%02x".format(it.toInt() and 255) }
        }
        else -> licenseUnsupported()
    }
}

internal fun kodiLicenseUrl(url: String, context: KodiLicenseContext): String =
    Regex("\\{([A-Z]+-[A-Z0-9]+)\\}").replace(url) {
        val name = it.groupValues[1]
        if (name != "CHA-B64U" && name != "CHA-MD5") licenseUnsupported()
        licensePlaceholder(name, context)
    }

internal fun kodiLicenseRequest(config: JSONObject, context: KodiLicenseContext): ByteArray {
    val template = config.optString("requestData")
    var body = if (template.isNotEmpty()) decodeLicenseBase64(template) else context.challenge.toString(BINARY)
    if (template.isNotEmpty()) {
        var size = body.length
        body = Regex("\\{([A-Z]+-[A-Z0-9]+)\\}").replace(body) {
            val replacement = licensePlaceholder(it.groupValues[1], context)
            size += replacement.length - it.value.length
            if (size > MAX_LICENSE_BYTES) licenseUnsupported()
            replacement
        }
    }
    val wrappers = config.optJSONArray("wrapper")
    if ((wrappers?.length() ?: 0) > 8) licenseUnsupported()
    for (index in 0 until (wrappers?.length() ?: 0)) {
        body = when (wrappers?.optString(index)) {
            "base64" -> Base64.encodeToString(body.toByteArray(BINARY), Base64.NO_WRAP)
            "urlenc" -> body.map { char ->
                if (char in 'a'..'z' || char in 'A'..'Z' || char in '0'..'9' || char in "_.~-")
                    char.toString()
                else "%%%02X".format(char.code)
            }.joinToString("")
            "none" -> body
            else -> licenseUnsupported()
        }
        bounded(body)
    }
    return bounded(body).toByteArray(BINARY)
}

internal fun kodiInitData(config: JSONObject, context: KodiLicenseContext): ByteArray {
    val data = decodeLicenseBase64(config.optString("initData")).toByteArray(BINARY)
    if (data.size >= 32 && ByteBuffer.wrap(data).getInt(0) == data.size &&
        ByteBuffer.wrap(data).getInt(4) == 0x70737368
    ) return data
    if (config.optString("keySystem") != "com.widevine.alpha") licenseUnsupported()
    val content = Regex("\\{(UUID|KID)\\}").replace(data.toString(BINARY)) {
        licensePlaceholder(if (it.groupValues[1] == "UUID") "KID-UUID" else "KID-HEX", context)
    }.toByteArray(BINARY)
    val payload = ByteArrayOutputStream()
    context.keyId?.let { payload.write(byteArrayOf(0x12, 16)); payload.write(it) }
    payload.write(0x22)
    var size = content.size
    do {
        payload.write((size and 127) or if (size >= 128) 128 else 0)
        size = size ushr 7
    } while (size > 0)
    payload.write(content)
    val bytes = payload.toByteArray()
    return ByteBuffer.allocate(32 + bytes.size).apply {
        putInt(32 + bytes.size)
        putInt(0x70737368)
        putInt(0)
        putLong(0xedef8ba979d64aceuL.toLong())
        putLong(0xa3c827dcd51d21eduL.toLong())
        putInt(bytes.size)
        put(bytes)
    }.array()
}

private fun licensePath(config: JSONObject): List<String> =
    config.optString("unwrapperPath").split('/').filter { it.isNotEmpty() }
        .map { it.replace("~1", "/").replace("~0", "~") }

private fun jsonAt(input: Any?, path: List<String>): Any? {
    var current = input
    for (part in path) {
        val node = current
        current = when (node) {
            is JSONObject -> node.opt(part)
            is JSONArray -> part.toIntOrNull()?.let(node::opt)
            else -> null
        }
    }
    return current
}

private fun jsonLicense(text: String, config: JSONObject): String {
    val root = try {
        JSONTokener(text).nextValue()
    } catch (_: Exception) {
        licenseUnsupported()
    }
    val path = licensePath(config)
    if (!config.optBoolean("unwrapperTraverse")) return jsonAt(root, path) as? String ?: licenseUnsupported()
    val pending = ArrayDeque<Pair<Any, Int>>()
    pending.add(root to 0)
    val found = mutableSetOf<String>()
    var count = 0
    while (pending.isNotEmpty()) {
        val (node, depth) = pending.removeLast()
        if (++count > 10_000 || depth > 64) licenseUnsupported()
        (jsonAt(node, path) as? String)?.let(found::add)
        when (node) {
            is JSONObject -> for (name in node.keys()) {
                if (pending.size >= 10_000) licenseUnsupported()
                node.opt(name)?.let { pending.add(it to depth + 1) }
            }
            is JSONArray -> for (index in 0 until node.length()) {
                if (pending.size >= 10_000) licenseUnsupported()
                node.opt(index)?.let { pending.add(it to depth + 1) }
            }
        }
    }
    return found.singleOrNull() ?: licenseUnsupported()
}

private fun xmlLicense(text: String, config: JSONObject): String {
    if (Regex("<!\\s*(?:DOCTYPE|ENTITY)\\b", RegexOption.IGNORE_CASE).containsMatchIn(text))
        licenseUnsupported()
    val root = try {
        val builder = DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = true
            isValidating = false
            isExpandEntityReferences = false
        }.newDocumentBuilder()
        builder.setEntityResolver { _, _ -> throw SAXException("External entities are not supported") }
        builder.setErrorHandler(object : DefaultHandler() {
            override fun error(error: SAXParseException) = throw error
            override fun fatalError(error: SAXParseException) = throw error
        })
        builder.parse(InputSource(StringReader(text))).documentElement
    } catch (_: Exception) {
        licenseUnsupported()
    }
    val path = licensePath(config)
    fun matches(node: Element, name: String?) = node.tagName == name || node.localName == name
    fun read(node: Element): String? {
        var current: Element? = node
        val parts = if (matches(node, path.firstOrNull())) path.drop(1) else path
        for (name in parts) {
            val children = current?.childNodes ?: return null
            current = (0 until children.length).asSequence().mapNotNull { children.item(it) as? Element }
                .firstOrNull { matches(it, name) }
        }
        return current?.textContent
    }
    if (!config.optBoolean("unwrapperTraverse")) return read(root) ?: licenseUnsupported()
    val pending = ArrayDeque<Element>()
    pending.add(root)
    val found = mutableSetOf<String>()
    var count = 0
    while (pending.isNotEmpty()) {
        val node = pending.removeLast()
        if (++count > 10_000) licenseUnsupported()
        read(node)?.let(found::add)
        for (index in 0 until node.childNodes.length) {
            if (pending.size >= 10_000) licenseUnsupported()
            (node.childNodes.item(index) as? Element)?.let(pending::add)
        }
    }
    return found.singleOrNull() ?: licenseUnsupported()
}

private fun automaticLicense(value: String, config: JSONObject): String {
    var body = value
    repeat(8) {
        val text = body.trim()
        body = when {
            text.startsWith('{') || text.startsWith('[') -> {
                if (config.optString("unwrapperPath").isNotEmpty()) jsonLicense(text, config)
                else {
                    val data = try { JSONObject(text) } catch (_: Exception) { licenseUnsupported() }
                    if (data.length() != 1) licenseUnsupported()
                    data.opt(data.keys().next()) as? String ?: licenseUnsupported()
                }
            }
            text.startsWith('<') -> xmlLicense(text, config)
            text.length >= 4 && Regex("[a-zA-Z0-9+/_-]+={0,2}").matches(text) -> decodeLicenseBase64(text)
            else -> return body
        }
        bounded(body)
    }
    return licenseUnsupported()
}

internal fun kodiLicenseResponse(config: JSONObject, input: ByteArray): ByteArray {
    var body = bounded(input.toString(BINARY))
    val wrappers = config.optJSONArray("unwrapper")
    if ((wrappers?.length() ?: 0) > 8) licenseUnsupported()
    for (index in 0 until (wrappers?.length() ?: 0)) {
        body = when (wrappers?.optString(index)) {
            "base64" -> decodeLicenseBase64(body)
            "json" -> jsonLicense(body.toByteArray(BINARY).toString(Charsets.UTF_8), config)
            "xml" -> xmlLicense(body.toByteArray(BINARY).toString(Charsets.UTF_8), config)
            "auto" -> automaticLicense(body, config)
            "headers" -> {
                val offset = body.indexOf("\r\n\r\n")
                if (offset < 0) licenseUnsupported()
                body.substring(offset + 4)
            }
            "none" -> body
            else -> licenseUnsupported()
        }
        bounded(body)
        if (body.any { it.code > 255 }) licenseUnsupported()
    }
    return body.toByteArray(BINARY)
}

/** Reads public key IDs from CENC initialization data, without inspecting license or key material. */
internal fun kodiKeyId(data: ByteArray?): ByteArray? {
    if (data == null || data.size > MAX_LICENSE_BYTES) return null
    val kids = mutableMapOf<String, ByteArray>()
    fun add(bytes: ByteArray) {
        if (kids.size < 64) kids[bytes.joinToString("") { "%02x".format(it.toInt() and 255) }] = bytes
    }
    var offset = 0
    while (offset <= data.size - 32) {
        val buffer = ByteBuffer.wrap(data)
        val size = buffer.getInt(offset)
        if (size < 32 || size > data.size - offset || buffer.getInt(offset + 4) != 0x70737368) return null
        val version = data[offset + 8].toInt() and 255
        var position = offset + 28
        if (version == 1) {
            val count = buffer.getInt(position)
            position += 4
            if (count < 0 || count > 64 || count > (offset + size - position - 4) / 16) return null
            repeat(count) {
                add(data.copyOfRange(position, position + 16))
                position += 16
            }
        } else if (version != 0) return null
        if (position > offset + size - 4) return null
        val length = buffer.getInt(position)
        position += 4
        if (length < 0 || length > offset + size - position) return null
        val widevine = buffer.getLong(offset + 12) == 0xedef8ba979d64aceuL.toLong() &&
            buffer.getLong(offset + 20) == 0xa3c827dcd51d21eduL.toLong()
        if (version == 0 && widevine) {
            val end = position + length
            fun varint(): Long? {
                var result = 0L
                for (shift in 0..63 step 7) {
                    if (position >= end) return null
                    val byte = data[position++].toInt() and 255
                    result = result or ((byte and 127).toLong() shl shift)
                    if (byte and 128 == 0) return result
                }
                return null
            }
            while (position < end) {
                val tag = varint() ?: return null
                when ((tag and 7).toInt()) {
                    0 -> if (varint() == null) return null
                    1 -> position += 8
                    2 -> {
                        val fieldLength = varint() ?: return null
                        if (fieldLength < 0 || fieldLength > end - position) return null
                        if (tag ushr 3 == 2L && fieldLength == 16L)
                            add(data.copyOfRange(position, position + 16))
                        position += fieldLength.toInt()
                    }
                    5 -> position += 4
                    else -> return null
                }
                if (position > end) return null
            }
        }
        offset += size
    }
    return kids.values.singleOrNull()
}
