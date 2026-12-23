package net.rinowa.app

import net.rinowa.app.crypto.CodeCheck
import net.rinowa.app.crypto.CodeFailure
import net.rinowa.app.crypto.DeviceVerificationClient
import net.rinowa.app.crypto.DeviceVerificationClient.Reply
import net.rinowa.app.crypto.DeviceVerificationException
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DeviceVerificationTest {
    private val curve = "A".repeat(43)

    private fun client(sent: MutableList<JSONObject> = mutableListOf(), reply: (JSONObject) -> Reply) =
        DeviceVerificationClient { body, _ ->
            sent += body
            reply(body)
        }

    private fun ok(body: String) = Reply(200, 0, JSONObject(body))

    @Test
    fun askingForTheCodeSendsOnlyTheDeviceAndItsPublicKey() = runBlocking {
        val sent = mutableListOf<JSONObject>()
        val wait = client(sent) { ok("""{"ok":true,"retryAfter":60}""") }.request("DEV", curve)
        assertEquals(60, wait)
        assertEquals("request", sent.single().getString("kind"))
        assertEquals("DEV", sent.single().getString("device"))
        assertEquals(curve, sent.single().getString("curve25519"))
        assertFalse(sent.single().has("code"))
    }

    @Test
    fun theServersAnswerBecomesAReason() = runBlocking {
        suspend fun check(body: String) = client { ok(body) }.verify("DEV", curve, "123456")
        assertEquals(CodeCheck.Verified, check("""{"verified":true}"""))
        assertEquals(CodeCheck.Rejected(CodeFailure.Wrong), check("""{"verified":false,"reason":"wrong"}"""))
        assertEquals(CodeCheck.Rejected(CodeFailure.Expired), check("""{"verified":false,"reason":"expired"}"""))
        assertEquals(CodeCheck.Rejected(CodeFailure.Locked), check("""{"verified":false,"reason":"locked"}"""))
        assertEquals(CodeCheck.Rejected(CodeFailure.None), check("""{"verified":false,"reason":"none"}"""))
        assertEquals(CodeCheck.Rejected(CodeFailure.Wrong), check("""{"verified":false}"""))
    }

    @Test
    fun theCodeTravelsOnlyInTheVerifyRequest() = runBlocking {
        val sent = mutableListOf<JSONObject>()
        client(sent) { ok("""{"verified":true}""") }.apply {
            status("DEV", curve)
            verify("DEV", curve, "123456")
        }
        assertFalse(sent[0].has("code"))
        assertEquals("123456", sent[1].getString("code"))
    }

    @Test
    fun refusalsKeepTheStatusAndTheWait() = runBlocking {
        val limited = client { Reply(429, 120, JSONObject("""{"error":"too_soon"}""")) }
        val failure = runCatching { limited.request("DEV", curve) }.exceptionOrNull()
        assertTrue(failure is DeviceVerificationException)
        assertEquals(429, (failure as DeviceVerificationException).status)
        assertEquals(120, failure.retryAfter)
        val unreadable = runCatching { client { Reply(200, 0, null) }.status("DEV", curve) }
        assertTrue(unreadable.exceptionOrNull() is DeviceVerificationException)
    }

    @Test
    fun theNameTravelsWithStatusAndVerifyOnly() = runBlocking {
        val sent = mutableListOf<JSONObject>()
        val named =
            DeviceVerificationClient(label = "Google Pixel 8") { body, _ ->
                sent += body
                ok("""{"verified":true,"ok":true}""")
            }
        named.status("DEV", curve)
        named.request("DEV", curve)
        named.verify("DEV", curve, "123456")
        assertEquals("Google Pixel 8", sent[0].getString("label"))
        assertEquals("android", sent[0].getString("platform"))
        assertFalse(sent[1].has("label"))
        assertEquals("Google Pixel 8", sent[2].getString("label"))
    }

    @Test
    fun theDeviceListIsReadWithoutKeys() = runBlocking {
        val sent = mutableListOf<JSONObject>()
        val rows =
            client(sent) {
                ok(
                    """{"devices":[{"device":"DEV","label":"Pixel","platform":"android","verifiedAt":"2026-10-11T00:00:00Z","current":true},""" +
                        """{"device":"WEB1","label":"","platform":"web","verifiedAt":"","current":false}]}"""
                )
            }.list("DEV", curve)
        assertEquals("list", sent.single().getString("kind"))
        assertEquals(listOf("DEV", "WEB1"), rows.map { it.device })
        assertTrue(rows[0].current)
        assertEquals("名前のない端末（WEB1）", net.rinowa.app.ui.security.deviceName(rows[1]))
        assertEquals("ウェブ", net.rinowa.app.ui.security.deviceKind(rows[1]))
        assertEquals("Androidアプリ", net.rinowa.app.ui.security.deviceKind(rows[0]))
        assertEquals("Pixel", net.rinowa.app.ui.security.deviceName(rows[0]))
    }

    @Test
    fun revokingNamesTheOtherDevice() = runBlocking {
        val sent = mutableListOf<JSONObject>()
        assertTrue(client(sent) { ok("""{"revoked":true}""") }.revoke("DEV", curve, "OLD"))
        assertEquals("revoke", sent.single().getString("kind"))
        assertEquals("DEV", sent.single().getString("device"))
        assertEquals("OLD", sent.single().getString("target"))
        val refused = runCatching { client { Reply(403, 0, JSONObject("""{"error":"not_trusted"}""")) }.revoke("DEV", curve, "OLD") }
        assertEquals(403, (refused.exceptionOrNull() as DeviceVerificationException).status)
    }

    @Test
    fun theModelNameDoesNotRepeatTheMaker() {
        assertEquals("Google Pixel 8", DeviceVerificationClient.deviceLabel("Google", "Pixel 8"))
        assertEquals("Samsung SM-S911B", DeviceVerificationClient.deviceLabel("samsung", "SM-S911B"))
        assertEquals("OnePlus 12", DeviceVerificationClient.deviceLabel("OnePlus", "OnePlus 12"))
        assertEquals("Sony", DeviceVerificationClient.deviceLabel("Sony", ""))
        assertEquals(40, DeviceVerificationClient.deviceLabel("A", "B".repeat(80)).length)
    }

    @Test
    fun ed25519IsSentWithStatusAndVerifyWhenSupplied() = runBlocking {
        val sent = mutableListOf<JSONObject>()
        val ed = "E".repeat(43)
        client(sent) { ok("""{"verified":true}""") }.apply {
            status("DEV", curve, ed)
            verify("DEV", curve, "123456", ed)
            status("DEV", curve)
        }
        assertEquals(ed, sent[0].getString("ed25519"))
        assertEquals(ed, sent[1].getString("ed25519"))
        assertFalse(sent[2].has("ed25519"))
    }

    @Test
    fun secretIsIssuedAndSentForDeviceManagementAndCleanup() = runBlocking {
        val secret = "a".repeat(64)
        val sent = mutableListOf<JSONObject>()
        val api =
            client(sent) { body ->
                when (body.getString("kind")) {
                    "status" -> ok("""{"verified":true,"secret":"$secret"}""")
                    "verify" -> ok("""{"verified":true,"secret":"$secret"}""")
                    "list" -> ok("""{"devices":[]}""")
                    "revoke" -> ok("""{"revoked":true}""")
                    "unregister-push" -> ok("""{"removed":true}""")
                    "session" -> ok("""{"token":"minted"}""")
                    else -> ok("""{}""")
                }
            }
        val status = api.statusWithSecret("DEV", curve)
        assertTrue(status.verified)
        assertEquals(secret, status.secret)

        val verified = api.verifyWithSecret("DEV", curve, "123456")
        assertEquals(CodeCheck.Verified, verified.result)
        assertEquals(secret, verified.secret)

        api.list("DEV", curve, secret)
        assertEquals(secret, sent[2].getString("secret"))

        assertTrue(api.revoke("DEV", curve, "OLD", secret))
        assertEquals(secret, sent[3].getString("secret"))

        assertTrue(api.unregisterPush("DEV", curve, "push-uuid", secret))
        assertEquals("unregister-push", sent[4].getString("kind"))
        assertEquals("push-uuid", sent[4].getString("pushDevice"))
        assertEquals(secret, sent[4].getString("secret"))

        assertEquals("minted", api.session("DEV", curve, secret))
        assertEquals("session", sent[5].getString("kind"))
        assertEquals(secret, sent[5].getString("secret"))
    }

    @Test
    fun closingTheAccountUsesTheFreshProofInsteadOfTheCurrentSignIn() = runBlocking {
        val proofs = mutableListOf<String?>()
        val api =
            DeviceVerificationClient { _, proof ->
                proofs += proof
                ok("""{"deleted":true,"token":"t"}""")
            }
        api.session("DEV", curve, "s")
        api.deleteAccount("DEV", curve, "s", "fresh")
        assertEquals(listOf(null, "fresh"), proofs)
    }
}
