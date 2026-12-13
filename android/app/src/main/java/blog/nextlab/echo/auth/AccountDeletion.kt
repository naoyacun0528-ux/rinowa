package blog.nextlab.echo.auth

/**
 * 本人確認に成功してから、取り返しのつかない処理を始める。
 *
 * 順序は 確認 → ドライブのバックアップ削除 → 端末の登録解除 → アカウント削除。
 * バックアップは Firebase の認証が生きているうちにしか消せないので、アカウントより先。
 * 消せなかったらアカウントには触れない。
 */
internal suspend fun verifiedAccountDeletion(
    verify: suspend () -> Result<Unit>,
    eraseBackups: suspend () -> Result<Unit> = { Result.success(Unit) },
    forgetPush: suspend () -> Unit,
    delete: suspend () -> Result<Unit>,
): Result<Unit> {
    val proof = verify()
    if (proof.isFailure) return proof
    val erased = eraseBackups()
    if (erased.isFailure) return erased
    forgetPush()
    return delete()
}
