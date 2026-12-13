package blog.nextlab.echo.auth

import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

/**
 * Authの削除に先立って消去予定を保存し、成功後のローカル消去までを中断させない。 認証削除後に掃除が失敗した場合は予定を残し、次回起動で再開する。
 * Firebaseへの接続を境界へ寄せ、実際の退会経路の障害を注入できるようにする。
 */
internal suspend fun retireAndDeleteAccount(
    mark: suspend () -> Unit,
    deleteIdentity: suspend () -> Unit,
    cancelMark: suspend () -> Unit,
    eraseLocal: suspend () -> Unit,
    publishSignedOut: () -> Unit,
) =
    withContext(NonCancellable) {
        mark()
        try {
            deleteIdentity()
        } catch (failure: Exception) {
            try {
                cancelMark()
            } catch (cleanup: Exception) {
                // 元の認証エラーを失わず、取消失敗も呼出元へ伝える。
                failure.addSuppressed(cleanup)
            }
            throw failure
        }
        // この段階ではAuthは既に削除済み。掃除失敗でも退会予定を取り消さない。
        try {
            eraseLocal()
        } finally {
            publishSignedOut()
        }
    }
