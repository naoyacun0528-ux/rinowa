package blog.nextlab.echo

import blog.nextlab.echo.crypto.ProblemBuffer
import org.junit.Assert.*
import org.junit.Test

class CryptoProblemsTest {
    @Test
    fun `diagnostics retain type and stage without exception messages or causes`() {
        val buffer = ProblemBuffer(20)
        try {
            val secret = "synthetic-message-key-identity"
            buffer.record(
                "synthetic/stage",
                IllegalStateException(secret, RuntimeException(secret)),
            )
            assertEquals(listOf("synthetic/stage: IllegalStateException"), buffer.recent)
            repeat(30) { buffer.record("synthetic/stage", Exception(secret)) }
            assertEquals(20, buffer.recent.size)
            assertFalse(buffer.recent.any { it.contains(secret) })
        } finally {
            buffer.clear()
        }
    }
}
