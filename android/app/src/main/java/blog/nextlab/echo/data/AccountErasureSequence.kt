package blog.nextlab.echo.data

import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

internal enum class ErasurePart {
    MEMORY,
    THREADS,
    RESTORED,
    SNAPSHOT,
    NOTIFICATIONS,
    BACKUP,
    CRYPTO,
    SCOPED_PREFERENCES,
    LEGACY,
    LEGACY_DEVICES,
    DIAGNOSTICS,
}

internal data class ErasureStep(val part: ErasurePart, val erase: suspend () -> Unit)

/** 停止確認後は各消去を試す。失敗を隠さず、全消去に成功するまで再開用の印を残す。 */
internal suspend fun eraseAccountSequence(
    mark: suspend () -> Unit,
    quiesce: suspend () -> Unit,
    steps: List<ErasureStep>,
    complete: suspend () -> Unit,
) =
    withContext(NonCancellable) {
        require(steps.map { it.part }.distinct().size == steps.size)
        mark()
        quiesce()
        var failure: Exception? = null
        for (step in steps) {
            try {
                step.erase()
            } catch (error: Exception) {
                if (failure == null) failure = error
                else if (error !== failure) failure.addSuppressed(error)
            }
        }
        failure?.let { throw it }
        complete()
    }
