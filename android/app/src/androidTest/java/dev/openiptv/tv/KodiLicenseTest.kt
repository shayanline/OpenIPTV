package dev.openiptv.tv

import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class KodiLicenseTest {
    private fun encoded(value: String): String =
        Base64.encodeToString(value.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)

    @Test
    fun rawChallengesRemainBinary() {
        val challenge = byteArrayOf(0, -1, 32)
        assertArrayEquals(challenge, kodiLicenseRequest(JSONObject(), KodiLicenseContext(challenge)))
        assertArrayEquals(challenge, kodiLicenseResponse(JSONObject(), challenge))
    }

    @Test
    fun requestTemplatesUseTheProvidedPublicIdentifiersAndOpaqueChallenge() {
        val context = KodiLicenseContext(
            byteArrayOf(0, -1), byteArrayOf(1, 2), ByteArray(16) { it.toByte() }, byteArrayOf(3, 4),
        )
        val template = """{"challenge":"{CHA-B64}","session":[{SID-DEC}],"kid":"{KID-UUID}","init":"{PSSH-B64}"}"""
        val result = kodiLicenseRequest(JSONObject().put("requestData", encoded(template)), context)
        assertEquals(
            """{"challenge":"AP8=","session":[1,2],"kid":"00010203-0405-0607-0809-0a0b0c0d0e0f","init":"AwQ="}""",
            result.toString(Charsets.UTF_8),
        )
        assertThrows(KodiPlaybackException::class.java) {
            kodiLicenseRequest(JSONObject().put("requestData", encoded("{SID-RAW}")),
                KodiLicenseContext(byteArrayOf(1)))
        }
    }

    @Test
    fun urlAndWrapperFormattingMatchesTheDocumentedVectors() {
        assertEquals(
            "https://example.invalid/license?c=YWJj&m=900150983cd24fb0d6963f7d28e17f72",
            kodiLicenseUrl("https://example.invalid/license?c={CHA-B64U}&m={CHA-MD5}",
                KodiLicenseContext("abc".toByteArray())),
        )
        assertThrows(KodiPlaybackException::class.java) {
            kodiLicenseUrl("https://example.invalid/{SID-B64}", KodiLicenseContext(byteArrayOf(1)))
        }
        val config = JSONObject().put("wrapper", JSONArray().put("base64").put("urlenc"))
        assertEquals("AP8%3D",
            kodiLicenseRequest(config, KodiLicenseContext(byteArrayOf(0, -1))).toString(Charsets.US_ASCII))
    }

    @Test
    fun jsonAndXmlExtractionReturnTheLicenseBytes() {
        val json = JSONObject().put("unwrapper", JSONArray().put("json").put("base64"))
            .put("unwrapperPath", "/data/0/license")
        assertArrayEquals(byteArrayOf(0, -1),
            kodiLicenseResponse(json, """{"data":[{"license":"AP8="}]}""".toByteArray()))
        val xml = JSONObject().put("unwrapper", JSONArray().put("xml").put("base64"))
            .put("unwrapperPath", "/Envelope/License")
        assertArrayEquals(byteArrayOf(0, -1),
            kodiLicenseResponse(xml, "<Envelope><License>AP8=</License></Envelope>".toByteArray()))
    }

    @Test
    fun ambiguousTraversalAndDocumentTypesAreRejected() {
        val json = JSONObject().put("unwrapper", JSONArray().put("json"))
            .put("unwrapperPath", "/license").put("unwrapperTraverse", true)
        assertThrows(KodiPlaybackException::class.java) {
            kodiLicenseResponse(json, """{"items":[{"license":"AA=="},{"license":"AQ=="}]}""".toByteArray())
        }
        val xml = JSONObject().put("unwrapper", JSONArray().put("xml")).put("unwrapperPath", "/License")
        assertThrows(KodiPlaybackException::class.java) {
            kodiLicenseResponse(xml, "<!DOCTYPE License><License>AA==</License>".toByteArray())
        }
    }

    @Test
    fun customWidevineDataPreservesItsPublicKeyIdentifierAndPsshRoundTrip() {
        val kid = ByteArray(16) { it.toByte() }
        val context = KodiLicenseContext(ByteArray(0), keyId = kid)
        val config = JSONObject().put("keySystem", "com.widevine.alpha").put("initData", encoded("content_{KID}"))
        val pssh = kodiInitData(config, context)
        assertArrayEquals(kid, kodiKeyId(pssh))
        assertArrayEquals(pssh, kodiInitData(JSONObject().put("keySystem", "com.widevine.alpha")
            .put("initData", Base64.encodeToString(pssh, Base64.NO_WRAP)), context))
    }
}
