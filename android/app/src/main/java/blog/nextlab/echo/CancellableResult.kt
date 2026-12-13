package blog.nextlab.echo

import kotlinx.coroutines.CancellationException

/** 画面を閉じた後の取得や保存を続けない。業務上の失敗だけをResultにする。 */
inline fun <T> cancellableResult(block: () -> T): Result<T> =
    try {
        Result.success(block())
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (failure: Throwable) {
        Result.failure(failure)
    }
