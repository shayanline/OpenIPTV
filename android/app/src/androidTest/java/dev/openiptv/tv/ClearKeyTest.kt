package dev.openiptv.tv

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ClearKeyTest {
    @Test
    fun buildsAnUnpaddedBase64UrlLicenseWithAllKeys() {
        val input = JSONObject()
            .put("00".repeat(16), "ff".repeat(16))
            .put("01".repeat(16), "23".repeat(16))
        val license = JSONObject(checkNotNull(localClearKeyResponse(input)).decodeToString())
        assertEquals("temporary", license.getString("type"))
        val entries = license.getJSONArray("keys")
        assertEquals(2, entries.length())
        val keys = (0 until entries.length()).associate { index ->
            val entry = entries.getJSONObject(index)
            assertEquals("oct", entry.getString("kty"))
            entry.getString("kid") to entry.getString("k")
        }
        assertEquals(
            mapOf(
                "AAAAAAAAAAAAAAAAAAAAAA" to "${"_".repeat(21)}w",
                "AQEBAQEBAQEBAQEBAQEBAQ" to "IyMjIyMjIyMjIyMjIyMjIw",
            ),
            keys,
        )
    }

    @Test
    fun rejectsMalformedKeysAtTheNativeBridge() {
        assertNull(localClearKeyResponse(JSONObject()))
        assertNull(localClearKeyResponse(JSONObject().put("short", "01".repeat(16))))
        assertNull(localClearKeyResponse(JSONObject().put("00".repeat(16), 123)))
    }
}
