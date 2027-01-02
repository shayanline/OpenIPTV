package dev.openiptv.tv

import androidx.media3.common.MediaItem
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class KodiPlaybackTest {
    @Test
    fun queryParametersPreserveSignedUrlsAndFragments() {
        val input = "https://example.invalid/live.mpd?signature=one%2Btwo#fragment"
        val decorated = appendKodiParameters(input, "?token=three%2Ffour")
        assertEquals(
            "https://example.invalid/live.mpd?signature=one%2Btwo&token=three%2Ffour#fragment",
            decorated,
        )
        assertEquals(decorated, appendKodiParameters(decorated, "token=three%2Ffour"))
    }

    @Test
    fun unsafeHeadersAreRejectedBeforeOpeningAMediaSource() {
        for ((name, value) in listOf(
            "Authorization" to "one\r\nX-Injected: two",
            "Host" to "unrelated.invalid",
            "Transfer-Encoding" to "chunked",
        )) {
            val error = assertThrows(KodiPlaybackException::class.java) {
                KodiPlayback(JSONObject().put("manifestHeaders", JSONObject().put(name, value)))
            }
            assertEquals("KODI_CONFIG_UNSUPPORTED", error.code)
        }
    }

    @Test
    fun unsupportedRequirementsAreNotSilentlyIgnoredByTheNativeBridge() {
        val error = assertThrows(KodiPlaybackException::class.java) {
            KodiPlayback(JSONObject().put("unsupported", JSONArray().put("config")))
        }
        assertEquals("KODI_CONFIG_UNSUPPORTED", error.code)
    }

    @Test
    fun manifestMimeTypeReachesTheMediaItemWithoutUrlSuffixGuessing() {
        val config = KodiPlayback(JSONObject().put("mimeType", "application/dash+xml"))
        val item = MediaItem.Builder().setUri("https://example.invalid/extensionless")
        config.configureItem(item)
        assertEquals("application/dash+xml", item.build().localConfiguration?.mimeType)
    }
}
