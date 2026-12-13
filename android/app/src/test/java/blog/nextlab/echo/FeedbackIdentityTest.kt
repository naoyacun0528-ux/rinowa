package blog.nextlab.echo

import blog.nextlab.echo.data.FeedbackIdentity
import org.junit.Assert.*
import org.junit.Test

class FeedbackIdentityTest {
    @Test
    fun authorAndVoteHashesArePerPostAndMatchCrossPlatformVector() {
        val author1 = FeedbackIdentity.authorHash("fb_vector_1", "uid_vector_alice")
        val author2 = FeedbackIdentity.authorHash("fb_vector_2", "uid_vector_alice")
        val vote1 = FeedbackIdentity.voteHash("fb_vector_1", "uid_vector_alice")
        val vote2 = FeedbackIdentity.voteHash("fb_vector_2", "uid_vector_alice")

        // 64桁の小文字16進 SHA-256 であり、生の uid を含まず、別投稿どうしで値が一致しない。
        val hex64 = Regex("^[0-9a-f]{64}$")
        for (value in listOf(author1, author2, vote1, vote2)) {
            assertTrue("64-char lowercase hex: $value", hex64.matches(value))
            assertFalse(value.contains("uid_vector_alice"))
        }
        assertNotEquals(author1, author2)
        assertNotEquals(vote1, vote2)
        assertNotEquals(author1, vote1)

        // Firestore Rules / Web と同じ固定ベクタに一致する。
        assertEquals(
            "98dc7ddc6b0a8f236fd46e90e4641b8ad1cddd374a146b144ac5dde324b7e8c6",
            FeedbackIdentity.authorHash("fb1", "uid_alice"),
        )
        assertEquals(
            "709896be67c8ff7e44340ea80c8f0f4f5cd1b3b79c6c6d64ed96afd6d8388900",
            FeedbackIdentity.voteHash("fb1", "uid_bob"),
        )
    }
}
