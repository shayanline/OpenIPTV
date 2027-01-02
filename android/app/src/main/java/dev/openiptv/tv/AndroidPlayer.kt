package dev.openiptv.tv

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.View
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackGroup
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.Timeline
import androidx.media3.common.VideoSize
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.DecoderReuseEvaluation
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager
import androidx.media3.exoplayer.drm.FrameworkMediaDrm
import androidx.media3.exoplayer.drm.LocalMediaDrmCallback
import androidx.media3.exoplayer.hls.HlsManifest
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.LoadEventInfo
import androidx.media3.exoplayer.source.MediaLoadData
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter
import androidx.media3.session.MediaSession
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import org.json.JSONArray
import org.json.JSONObject

@OptIn(UnstableApi::class)
internal class AndroidPlayer(
    private val context: Context,
    private val view: PlayerView,
    private val emit: (JSONObject) -> Unit,
) {
    var session: Long = 0
        private set
    private var player: ExoPlayer? = null
    private var qualityCandidate: ExoPlayer? = null
    private var qualityFailed = false
    private var qualityAlignments = 0
    private var hasPicture = false
    private var audioDecoderName: String? = null
    private var mediaSession: MediaSession? = null
    private var address: String? = null
    private var clearKeyResponse: ByteArray? = null
    private var kodi: KodiPlayback? = null
    private var adaptiveGuesses: List<String?>? = null
    private var finite = false
    private var positionMs = 0L
    private var wantsPlay = true
    private var muted = false
    private var inferHls = false
    private var switches = 0
    private var previousFormat: Format? = null
    private val bandwidthMeter = DefaultBandwidthMeter.Builder(context)
        .setInitialBitrateEstimate(5_000_000L).build()
    private data class QualityChoice(
        val mode: String = "adaptive",
        val width: Int = 0,
        val height: Int = 0,
        val bitrate: Int = 0,
    )
    private data class VideoChoice(val group: TrackGroup, val index: Int, val format: Format)
    private var quality = QualityChoice()
    private var defaultQuality = "adaptive"
    private data class TrackChoice(val group: TrackGroup, val index: Int, val type: Int)
    private var trackChoices = emptyList<TrackChoice>()
    private var trackSignature = ""
    private var trackRevision = 0L
    private val handler = Handler(Looper.getMainLooper())
    private val qualityTimeout = Runnable {
        cancelQualityCandidate()
        qualityFailed = true
        player?.let { publishQualities(it.currentTracks) }
    }
    private val ticker = object : Runnable {
        override fun run() {
            publishState()
            if (player != null) handler.postDelayed(this, 1_000)
        }
    }

    fun play(command: JSONObject, foreground: Boolean) {
        stop()
        session = command.getLong("session")
        val url = command.getString("url")
        if (!isNetworkAddress(Uri.parse(url))) {
            event("error", "INVALID_URI")
            return
        }
        try {
            kodi = command.optJSONObject("inputstream")?.let {
                KodiPlayback(it, command.optJSONObject("clearKeys"))
            }
        } catch (error: KodiPlaybackException) {
            event("error", error.code)
            return
        }
        if (kodi == null && command.has("clearKeys")) {
            val response = command.optJSONObject("clearKeys")?.let(::localClearKeyResponse)
            if (response == null) {
                event("error", "INVALID_CLEARKEY")
                return
            }
            if (!FrameworkMediaDrm.isCryptoSchemeSupported(C.CLEARKEY_UUID)) {
                event("error", "ERROR_CODE_DRM_SCHEME_UNSUPPORTED")
                return
            }
            clearKeyResponse = response
        }
        address = url
        finite = command.optString("mode") == "finite"
        positionMs = (command.optDouble("startSeconds", 0.0).coerceAtLeast(0.0) * 1_000).toLong()
        wantsPlay = true
        switches = 0
        previousFormat = null
        readQuality(command)
        val extension = Uri.parse(url).lastPathSegment.orEmpty().substringAfterLast('.', "")
        adaptiveGuesses = kodi?.mimeGuesses(url)
        inferHls = kodi?.mimeTypeFor(url) == null && clearKeyResponse == null && !finite && extension.lowercase() !in
            setOf("m3u8", "mpd", "ism", "ts", "mpegts", "mp4", "mkv", "webm", "mp3", "aac") &&
            adaptiveGuesses == null &&
            Util.inferContentTypeForUriAndMimeType(Uri.parse(url), null) == C.CONTENT_TYPE_OTHER
        setFit(command.optString("fit", "fit"))
        if (foreground) prepare()
    }

    private fun prepare(staging: Boolean = false) {
        try {
            prepareSource(staging)
        } catch (error: Exception) {
            if (staging) throw error
            event("error", (error as? KodiPlaybackException)?.code ?: "ERROR_CODE_UNSPECIFIED")
            stop()
        }
    }

    private fun prepareSource(staging: Boolean) {
        val url = address ?: return
        val inferredMime = if (adaptiveGuesses != null) adaptiveGuesses?.first()
            else kodi?.mimeTypeFor(url) ?: if (clearKeyResponse != null) MimeTypes.APPLICATION_MPD
            else if (inferHls) MimeTypes.APPLICATION_M3U8 else null
        val source = kodi?.sourceFactory(url, inferredMime) ?: DefaultMediaSourceFactory(
            DefaultHttpDataSource.Factory()
                .setUserAgent("OpenIPTV/${BuildConfig.VERSION_NAME}")
                .setConnectTimeoutMs(15_000)
                .setReadTimeoutMs(30_000)
                .setAllowCrossProtocolRedirects(true),
        )
        val item = MediaItem.Builder().setUri(url)
        inferredMime?.let(item::setMimeType)
        kodi?.configureItem(item)
        val response = clearKeyResponse
        if (response != null) {
            source.setDrmSessionManagerProvider {
                DefaultDrmSessionManager.Builder()
                    .setUuidAndExoMediaDrmProvider(C.CLEARKEY_UUID, FrameworkMediaDrm.DEFAULT_PROVIDER)
                    .setMultiSession(true)
                    .build(LocalMediaDrmCallback(response))
            }
            item.setMimeType(MimeTypes.APPLICATION_MPD)
                .setDrmConfiguration(MediaItem.DrmConfiguration.Builder(C.CLEARKEY_UUID).build())
        } else if (inferHls) {
            item.setMimeType(MimeTypes.APPLICATION_M3U8)
        }
        val owned = ExoPlayer.Builder(context, kodi?.renderers(context) ?: playbackRenderers(context))
            .setMediaSourceFactory(source).setBandwidthMeter(bandwidthMeter).build()
        if (staging) qualityCandidate = owned
        else {
            player = owned
            view.setKeepContentOnPlayerReset(true)
            view.player = owned
        }
        owned.trackSelectionParameters = owned.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
        kodi?.configureTracks(owned)
        applyQuality(owned, Tracks.EMPTY)
        owned.setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                .build(),
            true,
        )
        owned.setHandleAudioBecomingNoisy(true)
        owned.volume = if (muted || staging) 0f else 1f
        owned.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                if (qualityCandidate === owned) {
                    if (playbackState == Player.STATE_READY) finishQualitySwitch(owned)
                    return
                }
                if (player !== owned) return
                when (playbackState) {
                    Player.STATE_BUFFERING -> event("buffering")
                    Player.STATE_READY -> {
                        publishState()
                        if (owned.playWhenReady) event("playing")
                    }
                    Player.STATE_ENDED -> {
                        publishState()
                        event("ended")
                    }
                }
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (player === owned && isPlaying) event("playing")
            }

            override fun onTimelineChanged(timeline: Timeline, reason: Int) {
                if (player !== owned) return
                val start = kodi?.seekStartMs(owned) ?: 0L
                if (start > 0 && owned.currentPosition < start) owned.seekTo(start)
            }

            override fun onTracksChanged(tracks: Tracks) {
                if (player !== owned && qualityCandidate !== owned) return
                applyQuality(owned, tracks)
                if (player !== owned) return
                publishTracks(tracks)
                publishQualities(tracks)
                publishState()
            }

            override fun onVideoSizeChanged(videoSize: VideoSize) {
                if (player === owned) publishState()
            }

            override fun onRenderedFirstFrame() {
                if (player === owned) hasPicture = true
            }

            override fun onCues(cueGroup: CueGroup) {
                if (player !== owned) return
                val bitmap = cueGroup.cues.any { it.bitmap != null }
                view.subtitleView?.visibility = if (bitmap) View.VISIBLE else View.INVISIBLE
                publishCue(
                    if (bitmap) "" else cueGroup.cues.mapNotNull { it.text?.toString() }
                        .joinToString("\n").take(65_536),
                )
            }

            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                if (player !== owned || playWhenReady) return
                if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS ||
                    reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY
                ) key(19)
            }

            override fun onPlayerError(error: PlaybackException) {
                if (qualityCandidate === owned) {
                    qualityTimeout.run()
                    return
                }
                if (player !== owned) return
                var cause: Throwable? = error
                var status: Int? = null
                while (cause != null) {
                    if (cause is KodiPlaybackException) {
                        event("error", cause.code)
                        return
                    }
                    if (cause is HttpDataSource.InvalidResponseCodeException) {
                        status = cause.responseCode
                        break
                    }
                    cause = cause.cause
                }
                if (error.errorCode in setOf(
                        PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED,
                        PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED,
                    ) && (inferHls || (adaptiveGuesses?.size ?: 0) > 1)
                ) {
                    inferHls = false
                    adaptiveGuesses = adaptiveGuesses?.drop(1)
                    release()
                    prepare()
                    return
                }
                val suffix = if (status != null) " (http $status)" else ""
                event("error", "${error.errorCodeName}$suffix")
            }
        })
        owned.addAnalyticsListener(object : AnalyticsListener {
            override fun onLoadCompleted(
                eventTime: AnalyticsListener.EventTime,
                loadEventInfo: LoadEventInfo,
                mediaLoadData: MediaLoadData,
            ) {
                if (player === owned && mediaLoadData.dataType == C.DATA_TYPE_MANIFEST)
                    adaptiveGuesses = adaptiveGuesses?.take(1)
            }

            override fun onAudioDecoderInitialized(
                eventTime: AnalyticsListener.EventTime,
                decoderName: String,
                initializedTimestampMs: Long,
                initializationDurationMs: Long,
            ) {
                if (player !== owned) return
                audioDecoderName = decoderName
                publishState()
            }

            override fun onVideoInputFormatChanged(
                eventTime: AnalyticsListener.EventTime,
                format: Format,
                decoderReuseEvaluation: DecoderReuseEvaluation?,
            ) {
                if (player !== owned) return
                if (previousFormat != null && previousFormat != format) switches += 1
                previousFormat = format
                publishState()
            }

            override fun onAudioInputFormatChanged(
                eventTime: AnalyticsListener.EventTime,
                format: Format,
                decoderReuseEvaluation: DecoderReuseEvaluation?,
            ) {
                if (player === owned) publishState()
            }
        })
        if (!staging) bindMediaSession(owned)
        if (!finite && kodi?.fromBeginning == true && kodi?.windowLimitMs == 0L)
            owned.setMediaItem(item.build(), 0L)
        else owned.setMediaItem(item.build())
        val start = if (staging) player?.currentPosition ?: 0 else positionMs
        if (finite && start > 0) owned.seekTo(start)
        owned.prepare()
        owned.playWhenReady = wantsPlay && !staging
        if (!staging) {
            handler.removeCallbacks(ticker)
            handler.post(ticker)
        }
    }

    private fun bindMediaSession(owned: ExoPlayer) {
        mediaSession?.release()
        val controller = object : ForwardingPlayer(owned) {
            override fun play() = key(415)
            override fun pause() = key(19)
            override fun stop() = key(413)
            override fun setPlayWhenReady(playWhenReady: Boolean) =
                key(if (playWhenReady) 415 else 19)
        }
        mediaSession = MediaSession.Builder(context, controller).build()
    }

    private fun cancelQualityCandidate() {
        handler.removeCallbacks(qualityTimeout)
        val previous = qualityCandidate
        qualityCandidate = null
        previous?.release()
    }

    private fun finishQualitySwitch(candidate: ExoPlayer) {
        val current = player ?: return
        if (qualityCandidate !== candidate || !wantsPlay) return
        var position = current.currentPosition
        if (!finite && current.currentLiveOffset != C.TIME_UNSET &&
            candidate.duration > 0 && candidate.duration != C.TIME_UNSET
        ) position = (candidate.duration - current.currentLiveOffset).coerceAtLeast(0)
        if (candidate.isCurrentMediaItemSeekable && qualityAlignments < 2 &&
            kotlin.math.abs(candidate.currentPosition - position) > 150
        ) {
            qualityAlignments += 1
            candidate.seekTo(position)
            handler.post {
                if (qualityCandidate === candidate && candidate.playbackState == Player.STATE_READY) {
                    finishQualitySwitch(candidate)
                }
            }
            return
        }
        val selected = candidate.trackSelectionParameters.buildUpon()
        for (type in listOf(C.TRACK_TYPE_AUDIO, C.TRACK_TYPE_TEXT)) {
            selected.setTrackTypeDisabled(
                type, current.trackSelectionParameters.disabledTrackTypes.contains(type),
            )
            val sourceGroup = current.currentTracks.groups.firstOrNull {
                it.type == type && it.isSelected
            } ?: continue
            val sourceIndex = (0 until sourceGroup.length).firstOrNull {
                sourceGroup.isTrackSelected(it)
            } ?: continue
            val format = sourceGroup.getTrackFormat(sourceIndex)
            for (group in candidate.currentTracks.groups) {
                if (group.type != type) continue
                val index = (0 until group.length).firstOrNull {
                    group.getTrackFormat(it) == format
                } ?: continue
                selected.setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, listOf(index)))
                break
            }
        }
        val parameters = selected.build()
        if (parameters != candidate.trackSelectionParameters) {
            candidate.trackSelectionParameters = parameters
            handler.post {
                if (qualityCandidate === candidate && candidate.playbackState == Player.STATE_READY) {
                    finishQualitySwitch(candidate)
                }
            }
            return
        }
        handler.removeCallbacks(qualityTimeout)
        qualityCandidate = null
        player = candidate
        bindMediaSession(candidate)
        view.player = candidate
        candidate.volume = if (muted) 0f else 1f
        current.release()
        candidate.playWhenReady = wantsPlay
        publishTracks(candidate.currentTracks, true)
        publishCue("")
        publishQualities(candidate.currentTracks)
        publishState()
        event("playing")
    }

    fun pause() {
        wantsPlay = false
        player?.pause()
    }

    fun resumePlayback() {
        wantsPlay = true
        val prepared = qualityCandidate
        if (prepared != null && prepared.playbackState == Player.STATE_READY) {
            finishQualitySwitch(prepared)
            return
        }
        player?.play()
        if (qualityFailed && hasPicture) beginQualitySwitch()
    }

    fun seek(seconds: Double) {
        val current = player ?: return
        if (!seconds.isFinite() || (!finite && !current.isCurrentMediaItemSeekable)) return
        val end = if (current.duration > 0) current.duration - 1 else Long.MAX_VALUE
        val start = kodi?.seekStartMs(current) ?: 0L
        current.seekTo((seconds.coerceAtLeast(0.0) * 1_000).toLong().coerceIn(start, end.coerceAtLeast(start)))
        publishState()
    }

    fun setFit(fit: String) {
        view.resizeMode = when (fit) {
            "fill" -> AspectRatioFrameLayout.RESIZE_MODE_ZOOM
            "stretch" -> AspectRatioFrameLayout.RESIZE_MODE_FILL
            else -> AspectRatioFrameLayout.RESIZE_MODE_FIT
        }
    }

    fun setMuted(value: Boolean) {
        muted = value
        player?.volume = if (value) 0f else 1f
    }

    private fun publishTracks(tracks: Tracks, force: Boolean = false) {
        val choices = mutableListOf<TrackChoice>()
        val payload = JSONArray()
        val audioFormats = JSONArray()
        for (group in tracks.groups) {
            val type = group.type
            if (type != C.TRACK_TYPE_AUDIO && type != C.TRACK_TYPE_TEXT) continue
            for (index in 0 until group.length) {
                val format = group.getTrackFormat(index)
                if (type == C.TRACK_TYPE_AUDIO && audioFormats.length() < 64) {
                    audioFormats.put(
                        JSONObject()
                            .put("mime", format.sampleMimeType)
                            .put("codec", format.codecs)
                            .put("channels", format.channelCount)
                            .put("sampleRate", format.sampleRate)
                            .put("support", group.getTrackSupport(index))
                            .put("selected", group.isTrackSelected(index))
                            .put("default", format.selectionFlags and C.SELECTION_FLAG_DEFAULT != 0),
                    )
                }
                if (!group.isTrackSupported(index) || choices.size >= 512) continue
                val item = JSONObject()
                    .put("engineIndex", choices.size)
                    .put("kind", if (type == C.TRACK_TYPE_AUDIO) "audio" else "subtitle")
                    .put("label", format.label.orEmpty())
                    .put("language", format.language.orEmpty())
                    .put("selected", group.isTrackSelected(index))
                val role = format.roleFlags
                if (type == C.TRACK_TYPE_AUDIO && role and C.ROLE_FLAG_DESCRIBES_VIDEO != 0) {
                    item.put("accessibility", "descriptions")
                } else if (type == C.TRACK_TYPE_TEXT &&
                    role and (C.ROLE_FLAG_CAPTION or C.ROLE_FLAG_DESCRIBES_MUSIC_AND_SOUND) != 0
                ) item.put("accessibility", "sdh")
                choices.add(TrackChoice(group.mediaTrackGroup, index, type))
                payload.put(item)
            }
        }
        trackChoices = choices
        val signature = payload.toString()
        if (signature == trackSignature && !force) return
        if (signature != trackSignature) {
            trackRevision += 1
            trackSignature = signature
        }
        emit(
            JSONObject().put("type", "tracks").put("session", session)
                .put("revision", trackRevision).put("tracks", payload)
                .put("audioFormats", audioFormats),
        )
    }

    fun selectTrack(kind: String, index: Int?, revision: Long) {
        val current = player ?: return
        if (revision != trackRevision) {
            publishTracks(current.currentTracks, true)
            return
        }
        val type = when (kind) {
            "audio" -> C.TRACK_TYPE_AUDIO
            "subtitle" -> C.TRACK_TYPE_TEXT
            else -> return
        }
        val parameters = current.trackSelectionParameters.buildUpon().clearOverridesOfType(type)
        if (index == null) {
            if (type != C.TRACK_TYPE_TEXT) return
            parameters.setTrackTypeDisabled(type, true)
            view.subtitleView?.visibility = View.INVISIBLE
            publishCue("")
        } else {
            val choice = trackChoices.getOrNull(index) ?: return
            if (choice.type != type) return
            parameters.setTrackTypeDisabled(type, false)
                .setOverrideForType(TrackSelectionOverride(choice.group, listOf(choice.index)))
        }
        current.trackSelectionParameters = parameters.build()
    }

    private fun readQuality(command: JSONObject) {
        val modes = setOf("adaptive", "highest", "lowest")
        defaultQuality = command.optString("defaultQuality").takeIf { it in modes } ?: "adaptive"
        quality = when (val value = command.opt("quality")) {
            is String -> QualityChoice(value.takeIf { it in modes } ?: "adaptive")
            is JSONObject -> {
                val width = value.optInt("width", 0).coerceAtLeast(0)
                val height = value.optInt("height", 0).coerceAtLeast(0)
                val bitrate = value.optDouble("bitrate", 0.0)
                if (value.optString("mode") == "fixed" && bitrate.isFinite() && bitrate >= 0 &&
                    (bitrate > 0 || (width > 0 && height > 0))
                ) QualityChoice("fixed", width, height, bitrate.coerceAtMost(Int.MAX_VALUE.toDouble()).toInt())
                else QualityChoice()
            }
            else -> QualityChoice()
        }
    }

    private fun videoChoices(tracks: Tracks): List<VideoChoice> {
        val result = mutableListOf<VideoChoice>()
        for (group in tracks.groups) {
            if (group.type != C.TRACK_TYPE_VIDEO) continue
            for (index in 0 until group.length) {
                if (result.size >= 512) return result
                val format = group.getTrackFormat(index)
                if (!group.isTrackSupported(index) || format.roleFlags and C.ROLE_FLAG_TRICK_PLAY != 0) continue
                if (kodi?.allows(format) == false) continue
                result.add(VideoChoice(group.mediaTrackGroup, index, format))
            }
        }
        return result
    }

    private fun fixedVideoChoice(choices: List<VideoChoice>): VideoChoice? {
        if (quality.mode != "fixed") return null
        val dimensionsKnown = choices.any { it.format.width > 0 && it.format.height > 0 }
        return choices.filter {
            !dimensionsKnown || quality.width == 0 || quality.height == 0 ||
                (it.format.width == quality.width && it.format.height == quality.height)
        }.minByOrNull { kotlin.math.abs(it.format.bitrate.toLong() - quality.bitrate) }
    }

    private fun applyQuality(current: ExoPlayer, tracks: Tracks) {
        if (qualityCandidate != null && current === player) return
        val choices = videoChoices(tracks)
        val outside = kodi?.allows(quality.width, quality.height, quality.bitrate) == false
        val fixed = if (outside) null else fixedVideoChoice(choices)
        val mode = if (quality.mode == "fixed" && (outside || fixed == null && choices.isNotEmpty())) {
            defaultQuality
        } else quality.mode
        val parameters = current.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_VIDEO)
            .setViewportSizeToPhysicalDisplaySize(true)
            .setMinVideoSize(0, 0).setMaxVideoSize(kodi?.maxWidth ?: Int.MAX_VALUE, kodi?.maxHeight ?: Int.MAX_VALUE)
            .setMinVideoBitrate(0).setMaxVideoBitrate(kodi?.maxBandwidth ?: Int.MAX_VALUE)
            .setForceHighestSupportedBitrate(mode == "highest")
            .setForceLowestBitrate(mode == "lowest")
        if (mode != "adaptive") parameters.clearViewportSizeConstraints()
        if (fixed != null) {
            parameters.setOverrideForType(TrackSelectionOverride(fixed.group, listOf(fixed.index)))
        } else if (mode == "fixed") {
            // Constrain the first selection before the manifest supplies concrete track groups.
            if (quality.width > 0 && quality.height > 0) {
                parameters.setMinVideoSize(quality.width, quality.height)
                    .setMaxVideoSize(quality.width, quality.height)
            } else if (quality.bitrate > 0) {
                parameters.setMinVideoBitrate(quality.bitrate).setMaxVideoBitrate(quality.bitrate)
            }
            parameters.setForceHighestSupportedBitrate(true)
        }
        val next = parameters.build()
        if (next != current.trackSelectionParameters) current.trackSelectionParameters = next
    }

    private fun publishQualities(tracks: Tracks) {
        val choices = videoChoices(tracks)
        val payload = JSONArray()
        for ((index, choice) in choices.withIndex()) {
            payload.put(
                JSONObject().put("engineIndex", index)
                    .put("width", choice.format.width.coerceAtLeast(0))
                    .put("height", choice.format.height.coerceAtLeast(0))
                    .put("bitrate", choice.format.bitrate.coerceAtLeast(0)),
            )
        }
        emit(
            JSONObject().put("type", "qualities").put("session", session)
                .put("renditions", payload)
                .put("loading", qualityCandidate != null)
                .put("unavailable", qualityFailed ||
                    (quality.mode == "fixed" && choices.isNotEmpty() && fixedVideoChoice(choices) == null)),
        )
    }

    fun setQuality(command: JSONObject) {
        val previous = quality
        val previousDefault = defaultQuality
        readQuality(command)
        if (quality == previous && defaultQuality == previousDefault && !qualityFailed) return
        cancelQualityCandidate()
        qualityFailed = false
        val current = player ?: return
        val chosen = fixedVideoChoice(videoChoices(current.currentTracks))?.format
        val showing = current.videoFormat
        val sameFormat = chosen != null && showing != null &&
            chosen.width == showing.width && chosen.height == showing.height &&
            chosen.bitrate == showing.bitrate
        val parameters = current.trackSelectionParameters
        val alreadyAdaptive = quality.mode == "adaptive" &&
            !parameters.forceHighestSupportedBitrate && !parameters.forceLowestBitrate &&
            parameters.overrides.keys.none { it.type == C.TRACK_TYPE_VIDEO }
        if (hasPicture && !sameFormat && !alreadyAdaptive && kodi == null && clearKeyResponse == null)
            beginQualitySwitch()
        else applyQuality(current, current.currentTracks)
        publishQualities(current.currentTracks)
    }

    private fun beginQualitySwitch() {
        cancelQualityCandidate()
        qualityFailed = false
        qualityAlignments = 0
        try {
            prepare(staging = true)
            handler.postDelayed(qualityTimeout, 15_000)
        } catch (_: RuntimeException) {
            qualityTimeout.run()
        }
    }

    private fun publishCue(text: String) {
        emit(JSONObject().put("type", "cue").put("session", session).put("text", text))
    }

    fun suspendPlayback() {
        val current = player ?: return
        if (finite) positionMs = current.currentPosition
        wantsPlay = current.playWhenReady
        release()
    }

    fun restore() {
        if (address != null && player == null) prepare()
    }

    fun stop() {
        val previousKodi = kodi
        address = null
        clearKeyResponse = null
        kodi = null
        adaptiveGuesses = null
        positionMs = 0
        session = 0
        release()
        previousKodi?.close()
    }

    private fun release() {
        cancelQualityCandidate()
        qualityFailed = false
        hasPicture = false
        handler.removeCallbacks(ticker)
        mediaSession?.release()
        mediaSession = null
        view.player = null
        val previous = player
        player = null
        audioDecoderName = null
        previous?.release()
        publishTracks(Tracks.EMPTY)
        view.subtitleView?.visibility = View.INVISIBLE
        publishCue("")
    }

    fun publishState() {
        val current = player ?: return
        val seekable = current.isCurrentMediaItemSeekable && current.duration > 0
        val segment = (current.currentManifest as? HlsManifest)?.mediaPlaylist?.targetDurationUs
        val stats = JSONObject()
            .put("engine", "Media3")
            .put("switches", switches)
            .put("bufferSeconds", current.totalBufferedDuration / 1_000.0)
            .put("audioVolume", current.volume.toDouble())
            .put("audioDecoder", audioDecoderName ?: JSONObject.NULL)
            .put("audioDisabled", current.trackSelectionParameters.disabledTrackTypes.contains(C.TRACK_TYPE_AUDIO))
        current.videoFormat?.let { format ->
            if (format.width > 0) stats.put("width", format.width)
            if (format.height > 0) stats.put("height", format.height)
            if (format.pixelWidthHeightRatio.isFinite() && format.pixelWidthHeightRatio > 0) {
                stats.put("pixelAspectRatio", format.pixelWidthHeightRatio.toDouble())
            }
            if (format.bitrate > 0) stats.put("bitrate", format.bitrate)
            if (format.frameRate > 0) stats.put("frameRate", format.frameRate.toDouble())
            stats.put("videoCodec", format.codecs ?: format.sampleMimeType)
            playbackDynamicRange(format)?.let { range ->
                stats.put("dynamicRange", range).put("dynamicRangeSource", "engine")
            }
        }
        val size = current.videoSize
        if (size.width > 0 && size.height > 0) {
            stats.put("width", size.width).put("height", size.height)
            if (size.pixelWidthHeightRatio.isFinite() && size.pixelWidthHeightRatio > 0) {
                stats.put("pixelAspectRatio", size.pixelWidthHeightRatio.toDouble())
            }
        }
        current.audioFormat?.let { stats.put("audioCodec", it.codecs ?: it.sampleMimeType) }
        emit(
            JSONObject()
                .put("type", "state")
                .put("session", session)
                .put("position", current.currentPosition.coerceAtLeast(0) / 1_000.0)
                .put(
                    "duration",
                    if (current.duration == C.TIME_UNSET) JSONObject.NULL else current.duration / 1_000.0,
                )
                .put("seekableStart", if (seekable) (kodi?.seekStartMs(current) ?: 0L) / 1_000.0 else JSONObject.NULL)
                .put("seekableEnd", if (seekable) current.duration / 1_000.0 else JSONObject.NULL)
                .put("engineLiveEdge", if (!finite && seekable) current.duration / 1_000.0 else JSONObject.NULL)
                .put("segmentSeconds", if (segment != null && segment > 0) segment / 1_000_000.0 else JSONObject.NULL)
                .put("stats", stats),
        )
    }

    private fun event(name: String, code: String? = null) {
        emit(
            JSONObject()
                .put("type", "player")
                .put("session", session)
                .put("event", name)
                .put("code", code),
        )
    }

    private fun key(code: Int) {
        for (action in listOf("keydown", "keyup")) {
            emit(
                JSONObject().put("type", "key").put("code", code)
                    .put("action", action).put("repeat", false),
            )
        }
    }
}

private val hexClearKey = Regex("[0-9a-f]{32}")

internal fun localClearKeyResponse(keys: JSONObject): ByteArray? {
    if (keys.length() !in 1..64) return null
    val jwks = JSONArray()
    for (id in keys.keys()) {
        val key = keys.opt(id) as? String ?: return null
        if (!hexClearKey.matches(id) || !hexClearKey.matches(key)) return null
        jwks.put(
            JSONObject().put("kty", "oct").put("kid", encodeClearKey(id)).put("k", encodeClearKey(key)),
        )
    }
    return JSONObject().put("keys", jwks).put("type", "temporary").toString().toByteArray()
}

private fun encodeClearKey(hex: String): String = Base64.encodeToString(
    ByteArray(16) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() },
    Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
)
