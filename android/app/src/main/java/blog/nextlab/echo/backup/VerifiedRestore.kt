package blog.nextlab.echo.backup

import blog.nextlab.echo.core.model.UserId

/** 検証と本人確認が終わるまで、鍵も本文も既存の保存先へ取り込まない。 */
internal suspend fun restoreVerifiedArchive(
    plain: ByteArray,
    owner: () -> UserId?,
    importKeys: suspend (BackupArchive.Parsed) -> Unit,
    merge: (BackupArchive.Parsed) -> Unit,
): Int {
    val archive =
        BackupArchive.read(plain.toString(Charsets.UTF_8)) ?: error("このバックアップは、このバージョンでは読めません")
    check(owner() == archive.owner) { "このアカウントのバックアップではありません" }
    importKeys(archive)
    check(owner() == archive.owner) { "ログインし直してください" }
    merge(archive)
    return archive.entries.size
}
