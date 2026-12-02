package dev.openiptv.tv

import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ManagementHttpTest {
    private fun request(
        method: String = "GET",
        target: String = "/api/v1/state",
        host: String = "192.168.1.8:8976",
        headers: List<String> = emptyList(),
        body: String = "",
    ): String = "$method $target HTTP/1.1\r\nHost: $host\r\n" +
        headers.joinToString("") { "$it\r\n" } + "\r\n$body"

    private fun read(value: String) = ManagementHttp.read(value.byteInputStream())

    private fun rejects(status: Int, value: String) {
        val error = assertThrows(ManagementHttpError::class.java) { read(value) }
        assertEquals(status, error.status)
    }

    @Test fun requestQueriesAndAuthenticationReachTheSharedRouterUnchanged() {
        val parsed = read(request(
            target = "/api/v1/lineup?kind=live&offset=20",
            headers = listOf("Authorization: Bearer fixture:credential"),
        ))
        assertEquals("/api/v1/lineup?kind=live&offset=20", parsed.path)
        assertEquals("GET", parsed.method)
        assertEquals("Bearer fixture:credential", parsed.headers["authorization"])
    }

    @Test fun jsonLengthCountsUtf8Bytes() {
        val body = "{\"name\":\"Caf\u00e9\"}"
        val parsed = read(request(
            method = "POST",
            target = "/api/v1/pair",
            headers = listOf(
                "Content-Type: application/json",
                "Content-Length: ${body.toByteArray().size}",
                "Origin: http://192.168.1.8:8976",
            ),
            body = body,
        ))
        assertEquals(body, parsed.body)
    }

    @Test fun privateHostsAndLoopbackForwardingAreAllowed() {
        for (host in listOf("10.0.2.15:8976", "172.16.1.3:8976", "127.0.0.1:18976", "localhost:8976")) {
            assertEquals("GET", read(request(host = host)).method)
        }
    }

    @Test fun domainNamesPublicAddressesAndForeignOriginsAreRejected() {
        for (host in listOf("attacker.invalid:8976", "8.8.8.8:8976", "169.254.1.2:8976", "192.168.1.8:0")) {
            rejects(403, request(host = host))
        }
        for (origin in listOf("http://attacker.invalid", "null", "http://192.168.1.9:8976")) {
            rejects(403, request(headers = listOf("Origin: $origin")))
        }
    }

    @Test fun ambiguousFramingAndHeaderFoldingAreRejected() {
        for (headers in listOf(
            listOf("Content-Length: 0", "content-length: 0"),
            listOf("Content-Length: 0", "Transfer-Encoding: chunked"),
            listOf("Host: 192.168.1.9:8976"),
            listOf("Authorization: fixture", " continuation"),
            listOf("Content-Length : 0"),
            listOf("Expect: 100-continue"),
        )) rejects(400, request(headers = headers))
    }

    @Test fun headerAndBodyAllocationsAreBounded() {
        rejects(431, request(headers = listOf("X-Fixture: ${"a".repeat(8_192)}")))
        rejects(413, request(method = "POST", headers = listOf("Content-Length: 65537")))
        rejects(400, request(method = "POST", headers = listOf("Content-Length: 2147483648")))
        rejects(400, request(method = "POST", headers = listOf("Content-Length: -1")))
    }

    @Test fun truncatedAndInvalidUtf8BodiesAreRejected() {
        rejects(400, request(method = "POST", headers = listOf("Content-Length: 2"), body = "x"))
        val bytes = request(method = "POST", headers = listOf("Content-Length: 1"))
            .toByteArray() + byteArrayOf(0xff.toByte())
        assertEquals(400, assertThrows(ManagementHttpError::class.java) {
            ManagementHttp.read(bytes.inputStream())
        }.status)
    }

    @Test fun absoluteUrisFragmentsAndUnsupportedMethodsAreRejected() {
        for (target in listOf("http://attacker.invalid/api", "//attacker.invalid/api", "/api#fragment")) {
            rejects(400, request(target = target))
        }
        rejects(405, request(method = "DELETE"))
        rejects(400, request(headers = listOf("Content-Length: 1"), body = "x"))
    }

    @Test fun dashboardAssetsAreExplicitAndCannotEscapeTheirDirectories() {
        assertEquals("web/remote/index.html", ManagementHttp.assetPath("/"))
        assertEquals("web/remote/remote.css", ManagementHttp.assetPath("/remote.css"))
        assertEquals("web/remote/remote.js", ManagementHttp.assetPath("/remote.js"))
        assertEquals("web/remote/index.html", ManagementHttp.assetPath("/remote/?pair=fixture"))
        assertEquals("web/remote/remote.js", ManagementHttp.assetPath("/remote/remote.js"))
        assertEquals("web/fonts/fonts.css", ManagementHttp.assetPath("/fonts/fonts.css"))
        assertEquals("web/fonts/GoogleSans-Regular.woff2", ManagementHttp.assetPath("/fonts/GoogleSans-Regular.woff2"))
        assertEquals("web/icon.svg", ManagementHttp.assetPath("/icon.svg"))
        for (path in listOf("/remote/../index.html", "/remote/%2e%2e/index.html", "/fonts/../../index.html", "/index.html")) {
            assertNull(ManagementHttp.assetPath(path))
        }
    }

    @Test fun responsesCloseConnectionsAndDeclareTheActualByteLength() {
        val output = ByteArrayOutputStream()
        val body = "Caf\u00e9".toByteArray()
        ManagementHttp.write(output, 200, "text/plain; charset=utf-8", body)
        val response = output.toString("UTF-8")
        assertTrue(response.contains("Content-Length: ${body.size}\r\n"))
        assertTrue(response.contains("Connection: close\r\n"))
        assertTrue(response.endsWith("Caf\u00e9"))
    }

    @Test fun responseHeadersCannotInjectAnotherHeader() {
        val output = ByteArrayOutputStream()
        assertThrows(ManagementHttpError::class.java) {
            ManagementHttp.write(output, 200, "text/plain\r\nInjected: yes", ByteArray(0))
        }
        assertEquals(0, output.size())
    }

    @Test fun privateNetworkDetectionMatchesTheManagementContract() {
        for (address in listOf("10.0.2.15", "172.16.0.1", "172.31.255.254", "192.168.1.8")) {
            assertTrue(ManagementHttp.privateAddress(address))
        }
        for (address in listOf("127.0.0.1", "172.32.0.1", "169.254.1.2", "8.8.8.8", "192.168.1.999")) {
            assertFalse(ManagementHttp.privateAddress(address))
        }
    }
}
