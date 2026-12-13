package blog.nextlab.echo

import org.junit.Assert.assertEquals
import org.junit.Test

class KotlinFailureInspectionTest {
    @Test
    fun `comments strings raw strings and escaped identifiers are parsed as Kotlin`() {
        KotlinFailureInspection().use { inspection ->
            val triple = "\"\"\""
            val source =
                """
                fun sample() {
                    // runCatching { braces() }.getOrNull()
                    val text = "runCatching { braces() }.getOrNull()"
                    val raw = $triple runCatching { \"}\" }.getOrNull() $triple
                    `runCatching` { work() }
                        .getOrNull()
                    val good = runCatching { work() }
                    consume(good)
                }
            """
                    .trimIndent()
            assertEquals(1, inspection.inspect(source).size)
        }
    }

    @Test
    fun `empty failure callbacks and dropped success only results are rejected`() {
        KotlinFailureInspection().use { inspection ->
            assertEquals(
                4,
                inspection
                    .inspect(
                        """
                        fun sample() {
                            runCatching { work() }.onFailure { }.getOrNull()
                            runCatching { work() }.onSuccess { changed() }
                            try { work() } catch (_: Throwable) { }
                            try { work() } catch (failure: Exception) { return null }
                        }
                        """
                            .trimIndent()
                    )
                    .size,
            )
        }
    }

    @Test
    fun `real handlers explicit reasons and returned results are accepted`() {
        KotlinFailureInspection().use { inspection ->
            assertEquals(
                emptyList<String>(),
                inspection.inspect(
                    """
                    fun result() = runCatching { work() }
                    fun sample() {
                        runCatching { work() }.onFailure { report(it) }.getOrNull()
                        // swallow-ok: 消えている一時ファイルの削除は繰り返してよい。
                        runCatching { removeMissingTemporaryFile() }
                        try { work() } catch (failure: Exception) { report(failure) }
                        addSnapshotListener { snapshot, failure ->
                            if (failure != null) { callback(null, failure); return@addSnapshotListener }
                        }
                    }
                    """
                        .trimIndent()
                ),
            )
        }
    }

    @Test
    fun `listeners must pass the failure to a handler`() {
        KotlinFailureInspection().use { inspection ->
            assertEquals(
                1,
                inspection
                    .inspect(
                        """
                        fun sample() {
                            addSnapshotListener { snapshot, failure ->
                                if (failure != null) return@addSnapshotListener
                            }
                        }
                        """
                            .trimIndent()
                    )
                    .size,
            )
        }
    }
}
