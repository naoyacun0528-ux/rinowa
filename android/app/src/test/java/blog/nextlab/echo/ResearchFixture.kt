package blog.nextlab.echo

import java.io.File

/** Gradleが指定した正本を読む。実行時の作業ディレクトリには依存しない。 */
internal fun researchFixture(path: String): File {
    val root = requireNotNull(System.getProperty("rinowa.research")) { "rinowa.research must point to the shared fixture directory" }
    return File(root, path).also { check(it.isFile) { "Missing frozen fixture: $path" } }
}
