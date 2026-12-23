package net.rinowa.app

import net.rinowa.app.crypto.claimable
import net.rinowa.app.crypto.peerJson
import org.junit.Assert.*
import org.junit.Test

/** 相手が置いた壊れた鍵を、例外にせず「無い」とみなすこと。1台のために全員への送信を止めない。 */
class PeerKeysTest {
    @Test
    fun brokenJsonIsTheSameAsNoKey() {
        for (text in listOf(null, "", "{", "[]", "5", "null", "{bad}")) assertNull(text, peerJson(text))
        assertEquals("x", peerJson("""{"key":"x"}""")!!.getString("key"))
    }

    /** エンジンは、名前の形が違うものが1つでも混ざると返事を丸ごと断る。 */
    @Test
    fun onlyRealKeyNamesAreHandedToTheEngine() {
        assertTrue(claimable("signed_curve25519:AAAAAQ"))
        for (id in listOf("", "nonsense", "signed_curve25519", "signed_curve25519:", "curve25519:AAAAAQ", "signed_curve25519:a b"))
            assertFalse(id, claimable(id))
    }
}
