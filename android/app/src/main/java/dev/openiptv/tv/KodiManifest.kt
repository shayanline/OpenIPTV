package dev.openiptv.tv

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import androidx.media3.exoplayer.dash.manifest.DashManifest
import androidx.media3.exoplayer.dash.manifest.DashManifestParser
import androidx.media3.exoplayer.dash.manifest.UtcTimingElement
import androidx.media3.exoplayer.upstream.ParsingLoadable
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

@OptIn(UnstableApi::class)
internal class KodiBufferedSource(
    private val source: DataSource,
    private val transform: (ByteArray) -> ByteArray,
) : DataSource by source {
    private var bytes = ByteArray(0)
    private var position = 0
    private var openedUri: Uri? = null
    private var openedHeaders: Map<String, List<String>> = emptyMap()

    override fun open(spec: DataSpec): Long {
        position = 0
        try {
            val length = source.open(spec)
            openedUri = source.uri
            openedHeaders = source.responseHeaders
            if (length > 2 * 1024 * 1024) throw KodiPlaybackException("KODI_CONFIG_UNSUPPORTED")
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            while (true) {
                val count = source.read(buffer, 0, buffer.size)
                if (count == C.RESULT_END_OF_INPUT) break
                if (output.size() + count > 2 * 1024 * 1024)
                    throw KodiPlaybackException("KODI_CONFIG_UNSUPPORTED")
                output.write(buffer, 0, count)
            }
            bytes = transform(output.toByteArray())
            return bytes.size.toLong()
        } finally {
            source.close()
        }
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (position >= bytes.size) return C.RESULT_END_OF_INPUT
        val count = minOf(length, bytes.size - position)
        bytes.copyInto(buffer, offset, position, position + count)
        position += count
        return count
    }

    override fun getUri(): Uri? = openedUri
    override fun getResponseHeaders(): Map<String, List<String>> = openedHeaders
    override fun close() {
        bytes = ByteArray(0)
        position = 0
        openedUri = null
        openedHeaders = emptyMap()
    }
}

internal fun kodiHlsManifest(bytes: ByteArray): ByteArray {
    val text = bytes.toString(Charsets.UTF_8).removePrefix("\uFEFF")
    if (!text.startsWith("#EXTM3U")) return bytes
    return text.replace(Regex("^#EXT-X-ENDLIST[ \\t]*\\r?$", RegexOption.MULTILINE), "")
        .toByteArray(Charsets.UTF_8)
}

@OptIn(UnstableApi::class)
internal class KodiClockSource(
    private val manifest: DataSource,
    private val clock: DataSource,
    private val isClock: (Uri) -> Boolean,
) : DataSource {
    private var active = manifest
    override fun addTransferListener(listener: TransferListener) {
        manifest.addTransferListener(listener)
        clock.addTransferListener(listener)
    }
    override fun open(spec: DataSpec): Long {
        active = if (isClock(spec.uri)) clock else manifest
        return active.open(spec)
    }
    override fun read(buffer: ByteArray, offset: Int, length: Int): Int = active.read(buffer, offset, length)
    override fun getUri(): Uri? = active.uri
    override fun getResponseHeaders(): Map<String, List<String>> = active.responseHeaders
    override fun close() = active.close()
}

@OptIn(UnstableApi::class)
internal fun kodiUtcTiming(options: JSONObject): UtcTimingElement? {
    val timings = options.optJSONArray("utcTimings") ?: return null
    if (timings.length() > 16) throw KodiPlaybackException("KODI_CONFIG_UNSUPPORTED")
    for (index in 0 until timings.length()) {
        val timing = timings.optJSONObject(index) ?: continue
        val scheme = timing.optString("scheme")
        if (Regex("urn:mpeg:dash:utc:(direct|http-iso|http-xsdate):201[24]").matches(scheme))
            return UtcTimingElement(scheme, timing.optString("value"))
    }
    if (timings.length() > 0) throw KodiPlaybackException("KODI_CONFIG_UNSUPPORTED")
    return null
}

@OptIn(UnstableApi::class)
internal class KodiDashManifestParser(
    private val options: JSONObject,
    private val loaded: AtomicBoolean,
    private val clock: (String) -> Unit,
) : ParsingLoadable.Parser<DashManifest> {
    override fun parse(uri: Uri, input: InputStream): DashManifest {
        val manifest = DashManifestParser().parse(uri, input)
        val utc = manifest.utcTiming ?: kodiUtcTiming(options)
        utc?.let { clock(it.value) }
        val limit = options.optLong("timeshiftBufferLimit") * 1000
        val depth = if (manifest.dynamic && limit > 0 &&
            (manifest.timeShiftBufferDepthMs == C.TIME_UNSET || manifest.timeShiftBufferDepthMs > limit)
        ) limit else manifest.timeShiftBufferDepthMs
        val delay = options.optLong("liveDelay") * 1000
        loaded.set(true)
        return DashManifest(
            manifest.availabilityStartTimeMs, manifest.durationMs, manifest.minBufferTimeMs,
            manifest.dynamic, manifest.minUpdatePeriodMs, depth,
            if (manifest.dynamic && delay > 0) delay else manifest.suggestedPresentationDelayMs,
            manifest.publishTimeMs, manifest.programInformation, utc, manifest.serviceDescription,
            (0 until manifest.periodCount).map(manifest::getPeriod), manifest.locations,
        )
    }
}
