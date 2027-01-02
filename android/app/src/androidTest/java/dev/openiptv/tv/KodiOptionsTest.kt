package dev.openiptv.tv

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.ByteArrayDataSource
import androidx.media3.datasource.DataSourceInputStream
import androidx.media3.datasource.DataSpec
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.playlist.HlsMediaPlaylist
import androidx.media3.exoplayer.hls.playlist.HlsPlaylistParser
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@OptIn(UnstableApi::class)
@RunWith(AndroidJUnit4::class)
class KodiOptionsTest {
    @Test
    fun nativeTrackPreferencesKeepProviderLimitsAndSubtitleVisibility() {
        val config = KodiPlayback(JSONObject().put("options", JSONObject()
            .put("maxWidth", 1280).put("maxHeight", 720).put("maxBandwidth", 5_000_000)
            .put("audioLanguage", "fr").put("audioType", "impaired").put("subtitleLanguage", "ar")))
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        try {
            instrumentation.runOnMainSync {
                val player = ExoPlayer.Builder(instrumentation.targetContext).build()
                try {
                    player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
                    config.configureTracks(player)
                    val preferences = (player.trackSelector as DefaultTrackSelector).parameters
                    assertEquals(1280, preferences.maxVideoWidth)
                    assertEquals(720, preferences.maxVideoHeight)
                    assertEquals(5_000_000, preferences.maxVideoBitrate)
                    assertEquals(2, preferences.maxAudioChannelCount)
                    assertEquals("fr", preferences.preferredAudioLanguages.first())
                    assertEquals("ar", preferences.preferredTextLanguages.first())
                    assertEquals(C.ROLE_FLAG_DESCRIBES_VIDEO, preferences.preferredAudioRoleFlags)
                    assertFalse(preferences.exceedVideoConstraintsIfNecessary)
                    assertTrue(preferences.disabledTrackTypes.contains(C.TRACK_TYPE_TEXT))
                } finally {
                    player.release()
                }
            }
        } finally {
            config.close()
        }
    }

    @Test
    fun explicitTypesAndKnownSuffixesDoNotProbeAnotherManifestFormat() {
        val config = KodiPlayback(JSONObject())
        try {
            assertEquals("application/vnd.ms-sstr+xml", config.mimeTypeFor("https://example.invalid/live.ism/Manifest"))
            assertNull(config.mimeGuesses("https://example.invalid/live.ism/Manifest"))
            assertNull(config.mimeGuesses("https://example.invalid/movie.mp4"))
            assertEquals(MimeTypes.APPLICATION_M3U8, config.mimeGuesses("https://example.invalid/live")?.first())
        } finally {
            config.close()
        }
    }

    @Test
    fun kodiHlsMimeAliasesChooseTheAdaptiveSourceWithoutASuffix() {
        val progressive = KodiPlayback(JSONObject().put("mimeType", "Video/MP4; charset=utf-8"))
        assertEquals("video/mp4", progressive.mimeType)
        progressive.close()
        for (mime in listOf("application/vnd.apple.mpegurl", "application/x-mpegurl",
            "audio/mpegurl", "audio/x-mpegurl")) {
            val config = KodiPlayback(JSONObject().put("mimeType", mime))
            try {
                assertTrue(config.sourceFactory("https://example.invalid/live", null) is HlsMediaSource.Factory)
            } finally {
                config.close()
            }
        }
    }

    @Test
    fun hlsEndlistOverrideReachesTheActualPlaylistParser() {
        val uri = Uri.parse("https://example.invalid/live.m3u8")
        val input = "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:4,\none.ts\n#EXT-X-ENDLIST\n"
        val source = KodiBufferedSource(ByteArrayDataSource(input.toByteArray()), ::kodiHlsManifest)
        val playlist = DataSourceInputStream(source, DataSpec.Builder().setUri(uri).build()).use {
            HlsPlaylistParser().parse(uri, it) as HlsMediaPlaylist
        }
        assertFalse(playlist.hasEndTag)
        assertEquals(1, playlist.segments.size)
        assertEquals("one.ts", playlist.segments.first().url)
    }

    @Test
    fun dashWindowAndClockOverridesPreserveTheProviderManifest() {
        val options = JSONObject().put("liveDelay", 18).put("timeshiftBufferLimit", 3600)
            .put("utcTimings", JSONArray().put(JSONObject()
                .put("scheme", "urn:mpeg:dash:utc:http-iso:2014").put("value", "https://clock.invalid/time")))
        val loaded = AtomicBoolean()
        val clocks = mutableListOf<String>()
        val parser = KodiDashManifestParser(options, loaded, clocks::add)
        val xml = """
            <MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic"
              availabilityStartTime="2020-01-01T00:00:00Z" minBufferTime="PT1S"
              minimumUpdatePeriod="PT2S" timeShiftBufferDepth="PT14400S" suggestedPresentationDelay="PT30S">
              <Period id="p" start="PT0S">
                <AdaptationSet id="1" mimeType="video/mp4" codecs="avc1.42C01E">
                  <Representation id="v" bandwidth="500000" width="640" height="360">
                    <SegmentTemplate timescale="1" duration="2" startNumber="1"
                      initialization="init.mp4" media="segment-${'$'}Number${'$'}.m4s"/>
                  </Representation>
                </AdaptationSet>
              </Period>
            </MPD>
        """.trimIndent()
        val manifest = parser.parse(Uri.parse("https://example.invalid/live.mpd"), xml.byteInputStream())
        assertTrue(loaded.get())
        assertTrue(manifest.dynamic)
        assertEquals(3_600_000L, manifest.timeShiftBufferDepthMs)
        assertEquals(18_000L, manifest.suggestedPresentationDelayMs)
        assertEquals(1, manifest.periodCount)
        assertEquals("v", manifest.getPeriod(0).adaptationSets.first().representations.first().format.id)
        assertEquals(listOf("https://clock.invalid/time"), clocks)
    }
}
