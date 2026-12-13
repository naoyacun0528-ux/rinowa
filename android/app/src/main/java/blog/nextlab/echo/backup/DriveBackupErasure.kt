package blog.nextlab.echo.backup

/**
 * アカウント削除のとき、本人のドライブに残るバックアップの扱い。
 *
 * 消すかどうかは本人が選ぶ。ここは選ばれたあとに消すだけで、勝手には呼ばない。
 */
class DriveBackupErasure(
    private val authorization: DriveAuthorization,
    private val drive: DriveAppData,
) {
    /** バックアップの保存先の Google アカウント。連携していない、または確認できなければ null。 */
    suspend fun connectedEmail(): String? =
        runCatching { authorization.destinationEmail() }
            // swallow-ok: 確認できなければ選択肢を出さないだけ。残す側に倒れるので何も失わない。
            .getOrNull()

    suspend fun eraseAll(): Result<Int> = drive.deleteAll()
}
