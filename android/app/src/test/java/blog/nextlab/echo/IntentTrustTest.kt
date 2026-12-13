package blog.nextlab.echo

import blog.nextlab.echo.calls.CallPresence
import blog.nextlab.echo.core.model.MediaId
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 他のアプリや相手が書いた値で、通話を切られたり、保存先の外を指されたりしないこと。 */
class IntentTrustTest {

    @Test
    fun hangUpNeedsTheTokenOnlyTheNotificationCarries() {
        assertFalse("合言葉の無い intent は通さない", CallPresence.acceptsHangUp(null))
        assertFalse(CallPresence.acceptsHangUp(""))
        assertFalse(CallPresence.acceptsHangUp("blog.nextlab.echo.HANG_UP"))
        assertTrue(CallPresence.acceptsHangUp(CallPresence.hangUpToken))
    }

    @Test
    fun hangUpTokenIsUnguessable() {
        assertEquals(36, CallPresence.hangUpToken.length)
    }

    @Test
    fun mediaIdAcceptsOnlyAHexDigest() {
        val digest = "0123456789abcdef".repeat(4)
        assertTrue(MediaId(digest).isWellFormed)
        assertFalse(MediaId("").isWellFormed)
        assertFalse(MediaId(digest.uppercase()).isWellFormed)
        assertFalse(MediaId(digest.dropLast(1)).isWellFormed)
        assertFalse(MediaId("../" + digest.drop(3)).isWellFormed)
        assertFalse(MediaId(digest.dropLast(1) + "/").isWellFormed)
    }

    /** 直す前の状態の再現: 検証せずに名前へ連結すると、保存先の外を指せる。 */
    @Test
    fun anUnvalidatedIdEscapesTheMediaDirectory() {
        val directory = File("media-cache").canonicalFile
        val escaping = File(directory, "../crypto/store-password.sealed").canonicalFile
        assertFalse(escaping.path.startsWith(directory.path + File.separator))
        assertFalse(MediaId("../crypto/store-password").isWellFormed)
    }
}
