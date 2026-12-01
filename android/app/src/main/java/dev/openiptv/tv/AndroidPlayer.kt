package dev.openiptv.tv

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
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
import androidx.media3.common.VideoSize
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.DecoderReuseEvaluation
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.hls.HlsManifest
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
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
    private var audioDecoderName: String? = null
    private var mediaSession: MediaSession? = null
    private var address: String? = null
    private var finite = false
    private var positionMs = 0L
    private var wantsPlay = true
    private var muted = false
    private var inferHls = false
    private var switches = 0
    private var previousFormat: Format? = null
    private data class TrackChoice(val group: TrackGroup, val index: Int, val type: Int)
    private var trackChoices = emptyList<TrackChoice>()
    private var trackSignature = ""
    private var trackRevision = 0L
    private val handler = Handler(Looper.getMainLooper())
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
        address = url
        finite = command.optString("mode") == "finite"
        positionMs = (command.optDouble("startSeconds", 0.0).coerceAtLeast(0.0) * 1_000).toLong()
        wantsPlay = true
        switches = 0
        previousFormat = null
        val extension = Uri.parse(url).lastPathSegment.orEmpty().substringAfterLast('.', "")
        inferHls = !finite && extension.lowercase() !in
            setOf("m3u8", "mpd", "ism", "ts", "mpegts", "mp4", "mkv", "webm", "mp3", "aac")
        setFit(command.optString("fit", "fit"))
        if (foreground) prepare()
    }

    private fun prepare() {
        val url = address ?: return
        val source = DefaultMediaSourceFactory(
            DefaultHttpDataSource.Factory()
                .setUserAgent("OpenIPTV/${BuildConfig.VERSION_NAME}")
                .setConnectTimeoutMs(15_000)
                .setReadTimeoutMs(30_000)
                .setAllowCrossProtocolRedirects(true),
        )
        val owned = ExoPlayer.Builder(context, playbackRenderers(context))
            .setMediaSourceFactory(source).build()
        player = owned
        view.player = owned
        owned.trackSelectionParameters = owned.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
        owned.setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                .build(),
            true,
        )
        owned.setHandleAudioBecomingNoisy(true)
        owned.volume = if (muted) 0f else 1f
        owned.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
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

            override fun onTracksChanged(tracks: Tracks) {
                if (player !== owned) return
                publishTracks(tracks)
                publishState()
            }

            override fun onVideoSizeChanged(videoSize: VideoSize) {
                if (player === owned) publishState()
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
                if (player !== owned) return
                // Extensionless live URLs can carry either HLS or a progressive TS stream.
                if (inferHls && error.errorCode in setOf(
                        PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED,
                        PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED,
                    )
                ) {
                    inferHls = false
                    release()
                    prepare()
                    return
                }
                var cause: Throwable? = error
                var status: Int? = null
                while (cause != null) {
                    if (cause is HttpDataSource.InvalidResponseCodeException) {
                        status = cause.responseCode
                        break
                    }
                    cause = cause.cause
                }
                val suffix = if (status != null) " (http $status)" else ""
                event("error", "${error.errorCodeName}$suffix")
            }
        })
        owned.addAnalyticsListener(object : AnalyticsListener {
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
        // Controller commands take the same route as remote keys so React stays authoritative.
        val controller = object : ForwardingPlayer(owned) {
            override fun play() = key(415)
            override fun pause() = key(19)
            override fun stop() = key(413)
            override fun setPlayWhenReady(playWhenReady: Boolean) =
                key(if (playWhenReady) 415 else 19)
        }
        mediaSession = MediaSession.Builder(context, controller).build()
        val item = MediaItem.Builder().setUri(url)
        if (inferHls) item.setMimeType(MimeTypes.APPLICATION_M3U8)
        owned.setMediaItem(item.build())
        if (finite && positionMs > 0) owned.seekTo(positionMs)
        owned.prepare()
        owned.playWhenReady = wantsPlay
        handler.removeCallbacks(ticker)
        handler.post(ticker)
    }

    fun pause() {
        wantsPlay = false
        player?.pause()
    }

    fun resumePlayback() {
        wantsPlay = true
        player?.play()
    }

    fun seek(seconds: Double) {
        val current = player ?: return
        if (!seconds.isFinite() || (!finite && !current.isCurrentMediaItemSeekable)) return
        val end = if (current.duration > 0) current.duration - 1 else Long.MAX_VALUE
        current.seekTo((seconds.coerceAtLeast(0.0) * 1_000).toLong().coerceAtMost(end))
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
        address = null
        positionMs = 0
        session = 0
        release()
    }

    private fun release() {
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
                .put("seekableStart", if (seekable) 0.0 else JSONObject.NULL)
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
