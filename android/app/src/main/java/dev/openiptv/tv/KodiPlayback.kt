package dev.openiptv.tv

import android.content.Context
import android.net.Uri
import android.util.Base64
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.DrmInitData
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.dash.DashMediaSource
import androidx.media3.exoplayer.dash.DefaultDashChunkSource
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager
import androidx.media3.exoplayer.drm.ExoMediaDrm
import androidx.media3.exoplayer.drm.FrameworkMediaDrm
import androidx.media3.exoplayer.drm.HttpMediaDrmCallback
import androidx.media3.exoplayer.drm.LocalMediaDrmCallback
import androidx.media3.exoplayer.drm.MediaDrmCallback
import androidx.media3.exoplayer.drm.MediaDrmCallbackException
import androidx.media3.exoplayer.hls.HlsDataSourceFactory
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.smoothstreaming.DefaultSsChunkSource
import androidx.media3.exoplayer.smoothstreaming.SsMediaSource
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.Collections
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

internal class KodiPlaybackException(val code: String) : IllegalArgumentException(code)

@OptIn(UnstableApi::class)
internal class KodiPlayback(private val config: JSONObject, inlineKeys: JSONObject? = null) {
    val mimeType: String? = config.optString("mimeType").trim().takeIf { it.isNotEmpty() }?.let {
        when (it.substringBefore(';').trim().lowercase()) {
            "application/vnd.apple.mpegurl", "application/x-mpegurl",
            "audio/mpegurl", "audio/x-mpegurl" -> MimeTypes.APPLICATION_M3U8
            "application/dash+xml" -> MimeTypes.APPLICATION_MPD
            "application/vnd.ms-sstr+xml" -> MimeTypes.APPLICATION_SS
            else -> it.substringBefore(';').trim().lowercase()
        }
    }
    private val options = config.optJSONObject("options") ?: JSONObject()
    private val http = KodiHttp(options)
    private val provisionHttp = lazy { KodiHttp(JSONObject()) }
    private val clockUris = Collections.synchronizedSet(LinkedHashSet<Uri>())
    val usesDrm: Boolean get() = uuid != null
    val fromBeginning: Boolean get() = options.optBoolean("startFromBeginning")
    val windowLimitMs: Long get() = options.optLong("timeshiftBufferLimit") * 1000
    val maxWidth: Int get() = options.optInt("maxWidth", Int.MAX_VALUE)
    val maxHeight: Int get() = options.optInt("maxHeight", Int.MAX_VALUE)
    val maxBandwidth: Int get() = options.optLong("maxBandwidth", Int.MAX_VALUE.toLong())
        .coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
    private val drm: JSONObject?
    private val uuid: UUID?
    private val response: ByteArray?
    private val requestContexts = Collections.synchronizedMap(
        object : LinkedHashMap<ExoMediaDrm.KeyRequest, KodiLicenseContext>(64, 0.75f, true) {
            override fun removeEldestEntry(
                eldest: MutableMap.MutableEntry<ExoMediaDrm.KeyRequest, KodiLicenseContext>?,
            ): Boolean = size > 64
        },
    )

    init {
        if (config.optJSONArray("unsupported")?.length()?.let { it > 0 } == true) unsupported()
        headers(config.optJSONObject("commonHeaders"))
        headers(config.optJSONObject("manifestHeaders"))
        headers(config.optJSONObject("streamHeaders"))
        kodiUtcTiming(options)
        val entries = config.optJSONArray("drm")
        if ((entries?.length() ?: 0) > 64) unsupported()
        val candidates = (0 until (entries?.length() ?: 0)).mapNotNull { entries?.optJSONObject(it) }
        val usable = candidates.filter {
            it.optJSONArray("unsupported")?.length().let { length -> length == null || length == 0 } &&
                it.opt("secureDecoder") != false &&
                !(it.optBoolean("secureDecoder") && it.optString("keySystem") in setOf("org.w3.clearkey", "none"))
        }
        if (candidates.isNotEmpty() && usable.isEmpty()) unsupported()
        drm = usable.firstOrNull { entry ->
            entry.optString("keySystem") == "none" ||
                scheme(entry.optString("keySystem"))?.let(FrameworkMediaDrm::isCryptoSchemeSupported) == true
        }
        if (candidates.isNotEmpty() && drm == null)
            throw KodiPlaybackException("ERROR_CODE_DRM_SCHEME_UNSUPPORTED")
        uuid = drm?.optString("keySystem")?.let(::scheme)
        headers(drm?.optJSONObject("licenseHeaders"))
        val keys = if (uuid == C.CLEARKEY_UUID && inlineKeys != null) inlineKeys
            else drm?.optJSONObject("clearKeys")
        response = keys?.let(::localClearKeyResponse)
        if (keys != null && response == null) throw KodiPlaybackException("INVALID_CLEARKEY")
        val license = drm?.optString("licenseUrl").orEmpty()
        if (license.isNotEmpty() && !networkAddress(license)) unsupported()
        if (drm?.optString("certificate")?.isNotEmpty() == true && uuid != C.WIDEVINE_UUID) unsupported()
        if (drm?.optBoolean("secureDecoder") == true && uuid == C.CLEARKEY_UUID) unsupported()
    }

    fun configureItem(item: MediaItem.Builder) {
        mimeType?.let(item::setMimeType)
        val delay = options.optLong("liveDelay") * 1000
        if (fromBeginning || delay > 0 || windowLimitMs > 0) {
            val live = MediaItem.LiveConfiguration.Builder()
            if (windowLimitMs > 0) live.setMaxOffsetMs(windowLimitMs)
            if (fromBeginning && windowLimitMs > 0) live.setTargetOffsetMs(windowLimitMs)
            else if (delay > 0) live.setTargetOffsetMs(if (windowLimitMs > 0) minOf(delay, windowLimitMs) else delay)
            if (fromBeginning) live.setMinPlaybackSpeed(1f).setMaxPlaybackSpeed(1f)
            item.setLiveConfiguration(live.build())
        }
        uuid?.let { scheme ->
            item.setDrmConfiguration(
                MediaItem.DrmConfiguration.Builder(scheme)
                    .setMultiSession(drm?.optBoolean("forceSingleSession") != true)
                    .build(),
            )
        }
    }

    fun configureTracks(player: ExoPlayer) {
        val selector = player.trackSelector as? DefaultTrackSelector ?: unsupported()
        val parameters = selector.buildUponParameters()
        val language = options.optString("audioLanguage").ifEmpty {
            if (options.optString("audioType") == "original") options.optString("originalAudioLanguage") else ""
        }
        if (language.isNotEmpty()) {
            parameters.setPreferredAudioLanguage(language)
            if (options.opt("preferStereo") != false) parameters.setMaxAudioChannelCount(2)
            when (options.optString("audioType")) {
                "impaired" -> parameters.setPreferredAudioRoleFlags(C.ROLE_FLAG_DESCRIBES_VIDEO)
                "original" -> parameters.setPreferredAudioRoleFlags(C.ROLE_FLAG_MAIN)
            }
        }
        options.optString("subtitleLanguage").takeIf { it.isNotEmpty() }?.let(parameters::setPreferredTextLanguage)
        parameters.setMaxVideoSize(maxWidth, maxHeight).setMaxVideoBitrate(maxBandwidth)
        if (options.has("maxWidth") || options.has("maxHeight") || options.has("maxBandwidth"))
            parameters.setExceedVideoConstraintsIfNecessary(false)
        selector.parameters = parameters.build()
    }

    fun allows(width: Int, height: Int, bitrate: Int): Boolean =
        (width <= 0 || width <= maxWidth) && (height <= 0 || height <= maxHeight) &&
            (bitrate <= 0 || bitrate <= maxBandwidth)

    fun allows(format: Format): Boolean = allows(format.width, format.height, format.bitrate)

    fun seekStartMs(player: ExoPlayer): Long =
        if (player.isCurrentMediaItemLive && player.duration > 0 && windowLimitMs > 0)
            (player.duration - windowLimitMs).coerceAtLeast(0) else 0

    fun mimeTypeFor(url: String): String? = mimeType ?: when (
        Util.inferContentTypeForUriAndMimeType(Uri.parse(url), null)
    ) {
        C.CONTENT_TYPE_DASH -> MimeTypes.APPLICATION_MPD
        C.CONTENT_TYPE_HLS -> MimeTypes.APPLICATION_M3U8
        C.CONTENT_TYPE_SS -> MimeTypes.APPLICATION_SS
        else -> null
    }

    fun mimeGuesses(url: String): List<String?>? {
        val uri = Uri.parse(url)
        if (mimeType != null || Util.inferContentTypeForUriAndMimeType(uri, null) != C.CONTENT_TYPE_OTHER)
            return null
        val extension = uri.lastPathSegment.orEmpty().substringAfterLast('.', "").lowercase()
        if (extension in setOf("ts", "mpegts", "mp4", "mkv", "webm", "mp3", "aac")) return null
        return if (usesDrm) listOf(MimeTypes.APPLICATION_MPD, MimeTypes.APPLICATION_M3U8, MimeTypes.APPLICATION_SS, null)
            else listOf(MimeTypes.APPLICATION_M3U8, MimeTypes.APPLICATION_MPD, MimeTypes.APPLICATION_SS, null)
    }

    fun renderers(context: Context): DefaultRenderersFactory =
        playbackRenderers(context).apply {
            if (drm?.optBoolean("secureDecoder") == true) {
                setMediaCodecSelector { mime, secure, tunnel ->
                    MediaCodecSelector.DEFAULT.getDecoderInfos(
                        mime, secure || MimeTypes.isVideo(mime), tunnel,
                    )
                }
            }
        }

    fun sourceFactory(url: String, inferredMime: String?): MediaSource.Factory {
        val stream = dataFactory("stream")
        val manifest = dataFactory("manifest")
        val source: MediaSource.Factory = when (
            Util.inferContentTypeForUriAndMimeType(Uri.parse(url), mimeType ?: inferredMime)
        ) {
            C.CONTENT_TYPE_DASH -> {
                val loaded = AtomicBoolean()
                val requests = dataFactory("manifest", loaded)
                val clock = dataFactory("clock")
                val routed = DataSource.Factory {
                    KodiClockSource(requests.createDataSource(), clock.createDataSource(), clockUris::contains)
                }
                DashMediaSource.Factory(DefaultDashChunkSource.Factory(stream), routed)
                    .setManifestParser(KodiDashManifestParser(options, loaded) { value ->
                        if (value.length > 65_536) unsupported()
                        val clockUri = Uri.parse(value)
                        if (clockUri.scheme?.lowercase() in setOf("http", "https")) {
                            synchronized(clockUris) {
                                if (clockUris.size >= 16) clockUris.remove(clockUris.first())
                                clockUris.add(clockUri)
                            }
                        }
                    })
            }
            C.CONTENT_TYPE_SS -> SsMediaSource.Factory(DefaultSsChunkSource.Factory(stream), manifest)
            C.CONTENT_TYPE_HLS -> HlsMediaSource.Factory(HlsDataSourceFactory { type ->
                when (type) {
                    C.DATA_TYPE_MANIFEST -> if (options.optBoolean("hlsIgnoreEndlist"))
                        KodiBufferedSource(manifest.createDataSource(), ::kodiHlsManifest)
                        else manifest.createDataSource()
                    C.DATA_TYPE_DRM -> dataFactory("key").createDataSource()
                    else -> stream.createDataSource()
                }
            })
            else -> DefaultMediaSourceFactory(stream)
        }
        uuid?.let { scheme ->
            source.setDrmSessionManagerProvider {
                val provider = ExoMediaDrm.Provider { id ->
                    val mediaDrm = FrameworkMediaDrm.DEFAULT_PROVIDER.acquireExoMediaDrm(id)
                    try {
                        drm?.optString("certificate")?.takeIf { it.isNotBlank() }?.let {
                            mediaDrm.setPropertyByteArray("serviceCertificate", Base64.decode(it, Base64.DEFAULT))
                        }
                        object : ExoMediaDrm by mediaDrm {
                            override fun getKeyRequest(
                                scope: ByteArray,
                                schemeDatas: MutableList<DrmInitData.SchemeData>?,
                                keyType: Int,
                                optionalParameters: HashMap<String, String>?,
                            ): ExoMediaDrm.KeyRequest {
                                val original = schemeDatas?.firstOrNull()
                                val context = KodiLicenseContext(
                                    ByteArray(0), scope, kodiKeyId(original?.data), original?.data,
                                )
                                val initData = if (drm?.optString("initData")?.isNotEmpty() == true)
                                    kodiInitData(drm, context) else original?.data
                                val data = if (drm?.optString("initData")?.isNotEmpty() == true)
                                    mutableListOf(DrmInitData.SchemeData(
                                        id, original?.mimeType ?: MimeTypes.VIDEO_MP4, initData,
                                    )) else schemeDatas
                                val request = mediaDrm.getKeyRequest(scope, data, keyType, optionalParameters)
                                requestContexts[request] = KodiLicenseContext(
                                    request.data, scope.copyOf(), kodiKeyId(initData) ?: context.keyId, initData,
                                )
                                return request
                            }

                            override fun setOnEventListener(listener: ExoMediaDrm.OnEventListener?) {
                                mediaDrm.setOnEventListener(if (listener == null) null else
                                    ExoMediaDrm.OnEventListener { _, session, event, extra, data ->
                                        listener.onEvent(this, session, event, extra, data)
                                    })
                            }

                            override fun setOnKeyStatusChangeListener(listener: ExoMediaDrm.OnKeyStatusChangeListener?) {
                                mediaDrm.setOnKeyStatusChangeListener(if (listener == null) null else
                                    ExoMediaDrm.OnKeyStatusChangeListener { _, session, keys, usable ->
                                        listener.onKeyStatusChange(this, session, keys, usable)
                                    })
                            }

                            override fun setOnExpirationUpdateListener(listener: ExoMediaDrm.OnExpirationUpdateListener?) {
                                mediaDrm.setOnExpirationUpdateListener(if (listener == null) null else
                                    ExoMediaDrm.OnExpirationUpdateListener { _, session, expiration ->
                                        listener.onExpirationUpdate(this, session, expiration)
                                    })
                            }
                        }
                    } catch (error: Exception) {
                        mediaDrm.release()
                        throw error
                    }
                }
                val optional = drm?.optJSONObject("optionalKeyRequestParams")
                if ((optional?.length() ?: 0) > 64) unsupported()
                val parameters = optional?.keys()?.asSequence()?.associate { name ->
                    val value = optional.opt(name) as? String ?: unsupported()
                    if (name.isBlank() || name.length > 128 || value.length > 65_536) unsupported()
                    (if (scheme == C.PLAYREADY_UUID && name == "custom_data") "PRCustomData" else name) to value
                } ?: emptyMap()
                DefaultDrmSessionManager.Builder()
                    .setUuidAndExoMediaDrmProvider(scheme, provider)
                    .setMultiSession(drm?.optBoolean("forceSingleSession") != true)
                    .setKeyRequestParameters(HashMap(parameters))
                    .build(response?.let(::LocalMediaDrmCallback) ?: licenseCallback(scheme))
            }
        }
        return source
    }

    private fun dataFactory(kind: String, manifestLoaded: AtomicBoolean? = null): DataSource.Factory {
        val none = drm?.optString("keySystem") == "none"
        val scoped = when (kind) {
            "manifest" -> config.optJSONObject("manifestHeaders")
            "key" -> if (none) drm?.optJSONObject("licenseHeaders") else config.optJSONObject("streamHeaders")
            "clock" -> null
            else -> config.optJSONObject("streamHeaders")
        }
        val factory = httpFactory(headers(config.optJSONObject("commonHeaders")) + headers(scoped))
        return ResolvingDataSource.Factory(factory) { spec ->
            var url = spec.uri.toString()
            val params = when (kind) {
                "manifest" -> config.optString("manifestParams")
                "key" -> if (none) drm?.optString("licenseParams").orEmpty() else config.optString("streamParams")
                "clock" -> ""
                else -> config.optString("streamParams")
            }
            url = if (kind == "key" && none && params.startsWith("/")) "$url$params"
                else appendKodiParameters(url, params)
            if (kind == "manifest" && manifestLoaded?.get() == true)
                url = appendKodiParameters(url, config.optString("manifestUpdateParams"))
            spec.withUri(Uri.parse(url))
        }
    }

    private fun licenseCallback(scheme: UUID): MediaDrmCallback {
        val entry = drm ?: throw KodiPlaybackException("KODI_CONFIG_UNSUPPORTED")
        val licenseHeaders = headers(config.optJSONObject("commonHeaders")) +
            headers(entry.optJSONObject("licenseHeaders"))
        val factory = httpFactory(licenseHeaders)
        // Provisioning is owned by the CDM. Provider credentials must never reach that service.
        val provision = HttpMediaDrmCallback(null, provisionHttp.value.factory(emptyMap()))
        return object : MediaDrmCallback {
            override fun executeProvisionRequest(uuid: UUID, request: ExoMediaDrm.ProvisionRequest): MediaDrmCallback.Response =
                provision.executeProvisionRequest(uuid, request)

            override fun executeKeyRequest(uuid: UUID, request: ExoMediaDrm.KeyRequest): MediaDrmCallback.Response {
                var url = entry.optString("licenseUrl").ifBlank { request.licenseServerUrl }
                if (!networkAddress(url)) throw IOException("Invalid license URI")
                val context = requestContexts[request] ?: KodiLicenseContext(request.data)
                val params = entry.optString("licenseParams")
                url = if (params.startsWith("/")) "$url$params" else appendKodiParameters(url, params)
                url = kodiLicenseUrl(url, context)
                val get = entry.optString("licenseMethod") == "GET"
                val contentType = licenseHeaders["content-type"] ?: when (scheme) {
                    C.PLAYREADY_UUID -> "text/xml"
                    C.CLEARKEY_UUID -> "application/json"
                    else -> "application/octet-stream"
                }
                val source = factory.createDataSource()
                source.setRequestProperty("content-type", contentType)
                if (scheme == C.PLAYREADY_UUID)
                    source.setRequestProperty("soapaction", licenseHeaders["soapaction"] ?:
                        "http://schemas.microsoft.com/DRM/2007/03/protocols/AcquireLicense")
                headers(entry.optJSONObject("licenseHeaders")).forEach { (name, value) ->
                    source.setRequestProperty(name, value)
                }
                val spec = DataSpec.Builder().setUri(url)
                    .setHttpMethod(if (get) DataSpec.HTTP_METHOD_GET else DataSpec.HTTP_METHOD_POST)
                    .setHttpBody(if (get) null else kodiLicenseRequest(entry, context)).build()
                var total = 0L
                try {
                    source.open(spec)
                    val output = ByteArrayOutputStream()
                    val buffer = ByteArray(8192)
                    while (true) {
                        val count = source.read(buffer, 0, buffer.size)
                        if (count == C.RESULT_END_OF_INPUT) break
                        total += count
                        if (total > 2 * 1024 * 1024) throw IOException("License response too large")
                        output.write(buffer, 0, count)
                    }
                    return MediaDrmCallback.Response(kodiLicenseResponse(entry, output.toByteArray()))
                } catch (error: Exception) {
                    throw MediaDrmCallbackException(
                        spec, source.uri ?: spec.uri, source.responseHeaders, total, error,
                    )
                } finally {
                    source.close()
                }
            }
        }
    }

    private fun httpFactory(headers: Map<String, String>) = http.factory(headers)

    fun close() {
        http.close()
        if (provisionHttp.isInitialized()) provisionHttp.value.close()
        requestContexts.clear()
        clockUris.clear()
    }

    private fun headers(value: JSONObject?): Map<String, String> {
        if (value == null) return emptyMap()
        if (value.length() > 64) unsupported()
        val result = mutableMapOf<String, String>()
        for (name in value.keys()) {
            val data = value.opt(name) as? String ?: unsupported()
            if (!Regex("[!#$%&'*+.^_`|~0-9a-z-]+", RegexOption.IGNORE_CASE).matches(name) ||
                data.length > 65_536 || data.any { it == '\r' || it == '\n' || it == '\u0000' } ||
                name.lowercase() in setOf("host", "connection", "content-length", "transfer-encoding", "proxy-authorization")
            ) unsupported()
            result[name.lowercase()] = data
        }
        return result
    }

    private fun scheme(system: String): UUID? = when (system) {
        "org.w3.clearkey" -> C.CLEARKEY_UUID
        "com.widevine.alpha" -> C.WIDEVINE_UUID
        "com.microsoft.playready" -> C.PLAYREADY_UUID
        "com.huawei.wiseplay" -> UUID.fromString("3d5e6d35-9b9a-41e8-b843-dd3c6e72c42c")
        else -> null
    }

    private fun networkAddress(value: String): Boolean {
        val uri = Uri.parse(value)
        return value.none { it == '\r' || it == '\n' || it == '\u0000' } &&
            uri.scheme in setOf("http", "https") && !uri.host.isNullOrBlank()
    }

    private fun unsupported(): Nothing = throw KodiPlaybackException("KODI_CONFIG_UNSUPPORTED")
}

internal fun appendKodiParameters(url: String, params: String): String {
    val suffix = params.trimStart('?', '&')
    if (suffix.isEmpty()) return url
    val head = url.substringBefore('#')
    val fragment = if (url.contains('#')) "#${url.substringAfter('#')}" else ""
    val current = Uri.parse(head)
    val additions = Uri.parse("https://example.invalid/?$suffix")
    if (head.contains('?') && additions.queryParameterNames.all { name ->
            additions.getQueryParameters(name).all { it in current.getQueryParameters(name) }
        }
    ) return url
    val separator = if (!head.contains('?')) "?" else if (head.endsWith('?') || head.endsWith('&')) "" else "&"
    return "$head$separator$suffix$fragment"
}
