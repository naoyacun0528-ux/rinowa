package blog.nextlab.echo

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/** 構文木で失敗の破棄を検出する。文字列やコメントにある例を実行コードと扱わない。 */
class SwallowedErrorTest {
    @Test
    fun `production Kotlin sources do not silently discard failures`() {
        KotlinFailureInspection().use { inspection ->
            val roots =
                listOf("src/main/java", "src/debug/java", "src/release/java").map(::File).filter {
                    it.isDirectory
                }
            check(roots.isNotEmpty()) { "Kotlin source roots are missing" }
            val failures =
                roots
                    .asSequence()
                    .flatMap { it.walkTopDown() }
                    .filter { it.isFile && it.extension == "kt" }
                    .flatMap { file -> inspection.inspect(file.readText(), file.name).asSequence() }
                    .toList()
            assertTrue(
                "失敗を処理するか、swallow-ok: に理由を記す:\n" + failures.joinToString("\n"),
                failures.isEmpty(),
            )
        }
    }
}
