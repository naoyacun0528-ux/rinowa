package net.rinowa.app

import net.rinowa.app.crypto.DeviceKeys
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DeviceKeysTest {
    private val curve = "a+b/" + "C".repeat(39)
    private val ed = "e+d/" + "E".repeat(39)

    /** 署名する文字列は、公開する文字列から signatures を除いて名前順に並べたものと、1文字も違わない。 */
    @Test
    fun theSignedStringIsTheCanonicalFormOfWhatIsPublished() {
        val signed = JSONObject(DeviceKeys.signed("@u:lowan.local", "DEV1", curve, ed, "sig/1+"))
        assertEquals("sig/1+", signed.getJSONObject("signatures").getJSONObject("@u:lowan.local").getString("ed25519:DEV1"))
        signed.remove("signatures")
        val unsigned = DeviceKeys.unsigned("@u:lowan.local", "DEV1", curve, ed)
        val plain = JSONObject(unsigned)
        assertEquals(plain.keys().asSequence().toSet(), signed.keys().asSequence().toSet())
        for (key in plain.keys()) assertEquals(plain.get(key).toString(), signed.get(key).toString())
        val order = listOf("algorithms", "device_id", "keys", "user_id").map { unsigned.indexOf("\"$it\"") }
        assertEquals(order.sorted(), order)
        assertFalse(unsigned.any { it.isWhitespace() || it == '\\' })
    }

    /** firestore.rules の deviceKeysShape と同じ形。順番や空白が違うと、公開を断られる。 */
    @Test
    fun thePublishedStringFitsTheRules() {
        val escape = { key: String -> key.replace("+", "\\+").replace("/", "\\\\?/") }
        val shape =
            Regex(
                "\\{\"algorithms\":\\[[A-Za-z0-9.,\"_-]*\\],\"device_id\":\"DEV1\",\"keys\":\\{\"curve25519:DEV1\":\"" +
                    escape(curve) + "\",\"ed25519:DEV1\":\"" + escape(ed) +
                    "\"\\},\"signatures\":\\{[^{}]*\\{[^{}]*\\}\\}(?:,\"unsigned\":\\{[^{}]*\\})?,\"user_id\":\"[^\"\\\\]*\"\\}"
            )
        assertTrue(shape.matches(DeviceKeys.signed("@u:lowan.local", "DEV1", curve, ed, "sig/1+")))
    }
}
