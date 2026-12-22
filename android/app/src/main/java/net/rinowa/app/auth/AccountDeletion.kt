package net.rinowa.app.auth

import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

/**
 * 本人確認に成功してから、取り返しのつかない処理を始める。
 *
 * 順序は 確認 → ドライブのバックアップ削除 → サーバーのデータ削除 → アカウント削除。
 * バックアップは Firebase の認証が生きているうちにしか消せないので、アカウントより先。
 * 消せなかったらアカウントには触れない。
 *
 * データを消し始めたら、画面が閉じても最後まで進める。そのあとで止まったら [restore] で端末を使える状態へ戻す。
 */
internal suspend fun verifiedAccountDeletion(
    verify: suspend () -> Result<Unit>,
    eraseBackups: suspend () -> Result<Unit> = { Result.success(Unit) },
    eraseData: suspend () -> Result<Unit>,
    delete: suspend () -> Result<Unit>,
    restore: suspend () -> Unit = {},
): Result<Unit> {
    val proof = verify()
    if (proof.isFailure) return proof
    val erased = eraseBackups()
    if (erased.isFailure) return erased
    return withContext(NonCancellable) {
        val data = eraseData()
        val result = if (data.isFailure) data else delete()
        if (result.isFailure) restore()
        result
    }
}
