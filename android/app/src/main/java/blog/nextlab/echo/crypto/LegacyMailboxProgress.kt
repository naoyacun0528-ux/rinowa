package blog.nextlab.echo.crypto

/**
 * 受信箱の、古い形式の封筒をどこまで読んだか。端末に保存して、起動をまたいで続きから読む。
 *
 * 古い形式の封筒は、宛先の端末が書かれていない。今のアプリは書くので、新しい封筒は端末宛ての問い合わせで取れる。
 * 古い形式を読むのは、古い版のアプリから届くものを取りこぼさないための保険で、起動のたびに読む必要はない。
 */
interface LegacyMailboxProgress {
    /** 最後に読んだ時刻（ミリ秒）。まだなら 0。 */
    fun lastScanAt(owner: String): Long

    /** 次に読み始める位置（直前に読んだ最後の文書のID）。先頭からなら null。 */
    fun cursor(owner: String): String?

    fun save(owner: String, at: Long, cursor: String?)
}
