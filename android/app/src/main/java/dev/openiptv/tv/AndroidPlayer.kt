package dev.openiptv.tv

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.DecoderReuseEvaluation
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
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
    private var mediaSession: MediaSession? = null
    private var address: String? = null
    private var finite = false
    private var positionMs = 0L
    private var wantsPlay = true
    private var muted = false
    private var inferHls = false
    private var switches = 0
    private var previousFormat: Format? = null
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
        val owned = ExoPlayer.Builder(context).setMediaSourceFactory(source).build()
        player = owned
        view.player = owned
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
        if (!finite || !seconds.isFinite()) return
        player?.seekTo((seconds.coerceAtLeast(0.0) * 1_000).toLong())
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
        previous?.release()
    }

    fun publishState() {
        val current = player ?: return
        val stats = JSONObject()
            .put("engine", "Media3")
            .put("switches", switches)
            .put("bufferSeconds", current.totalBufferedDuration / 1_000.0)
        current.videoFormat?.let { format ->
            if (format.width > 0) stats.put("width", format.width)
            if (format.height > 0) stats.put("height", format.height)
            if (format.bitrate > 0) stats.put("bitrate", format.bitrate)
            if (format.frameRate > 0) stats.put("frameRate", format.frameRate.toDouble())
            stats.put("videoCodec", format.codecs ?: format.sampleMimeType)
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
