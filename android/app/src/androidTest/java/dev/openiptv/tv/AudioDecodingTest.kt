package dev.openiptv.tv

import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.ffmpeg.FfmpegAudioRenderer
import androidx.media3.decoder.ffmpeg.FfmpegLibrary
import androidx.media3.exoplayer.RendererCapabilities
import androidx.media3.exoplayer.audio.AudioRendererEventListener
import androidx.media3.exoplayer.audio.MediaCodecAudioRenderer
import androidx.media3.exoplayer.metadata.MetadataOutput
import androidx.media3.exoplayer.text.TextOutput
import androidx.media3.exoplayer.video.VideoRendererEventListener
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 26)
@OptIn(UnstableApi::class)
class AudioDecodingTest {
    @Test
    fun nativeAudioRemainsPreferredAndSoftwareHandlesEac3Surround() {
        assertTrue("FFmpeg must load on the installed device ABI", FfmpegLibrary.isAvailable())
        assertTrue("The native library must include EAC3", FfmpegLibrary.supportsFormat(MimeTypes.AUDIO_E_AC3))
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val renderers = playbackRenderers(InstrumentationRegistry.getInstrumentation().targetContext)
                .createRenderers(
                    Handler(Looper.getMainLooper()),
                    object : VideoRendererEventListener {},
                    object : AudioRendererEventListener {},
                    object : TextOutput {
                        override fun onCues(cueGroup: CueGroup) {}
                    },
                    MetadataOutput {},
                )
                .filter { it.trackType == C.TRACK_TYPE_AUDIO }
            assertTrue("Native audio must be preferred", renderers.first() is MediaCodecAudioRenderer)
            val software = renderers.filterIsInstance<FfmpegAudioRenderer>().single()
            val format = Format.Builder().setSampleMimeType(MimeTypes.AUDIO_E_AC3)
                .setChannelCount(6).setSampleRate(48_000).build()
            assertEquals(
                "The affected 5.1 format must be selectable",
                C.FORMAT_HANDLED,
                RendererCapabilities.getFormatSupport(software.supportsFormat(format)),
            )
        }
    }
}
