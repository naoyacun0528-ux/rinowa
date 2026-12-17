package net.rinowa.app.backup

import net.rinowa.app.core.model.UserId
import net.rinowa.app.data.ConversationRepository
import net.rinowa.app.data.MessageRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

/**
 * バックアップを作り、戻す。
 *
 * 流れ:
 * ```
 * メッセージ（ここで復号）→ BackupArchive → BackupCipher → DriveAppData
 * ```
 *
 * 各段は他所の担当。このクラスは*何を*いつやるかだけを決め、JSON も AES も HTTP も 知らない。理由はいつもと同じで、暗号化を変える日に直すファイルがちょうど1つで済むように。
 *
 * メディアのバイト列は含めない。参照先が保存期間内に残っている場合だけ取り直せる。 読めないメッセージは飛ばして件数を返す。1件も読めないときは保存しない。
 * 変化のない会話は、パスワードで暗号化した完全なローカル書庫から再利用する。
 *
 * 復元はサーバーに何も書かない。この端末が復号できないメッセージの平文を教えるだけで、 ほかには手を触れない（[RestoredMessages]）。
 */
class BackupRepository(
    private val conversations: ConversationRepository,
    private val messages: MessageRepository,
    private val restored: RestoredMessages,
    private val drive: DriveAppData,
    private val now: () -> Long = System::currentTimeMillis,
    private val exportKeys: (suspend (UserId, String) -> String?)? = null,
    private val importKeys: (suspend (UserId, String, String) -> Unit)? = null,
    private val currentOwner: (() -> UserId?)? = null,
    private val snapshot: BackupSnapshot? = null,
) {
    private val operations = Mutex()

    private suspend fun <T> serialized(block: suspend () -> T): Result<T> = operations.withLock {
        try {
            Result.success(block())
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            Result.failure(failure)
        }
    }

    private fun checkOwner(me: UserId) {
        check(currentOwner == null || currentOwner.invoke() == me) { "ログインし直してください" }
    }

    class Summary(val conversations: Int, val messages: Int, val bytes: Int, val skipped: Int = 0)

    /**
     * 書庫を作って送る。
     *
     * @param secret バックアップパスワード。**失うとバックアップも失う**。これ無しで 開ける仕組みはここにも他所にも無い。
     */
    suspend fun backUp(
        me: UserId,
        secret: CharArray,
        onlyChanged: Boolean = false,
    ): Result<Summary> = serialized {
        checkOwner(me)
        require(BackupPassword.valid(secret)) { BackupPassword.hint }
        val list =
            withTimeoutOrNull(CONVERSATION_WAIT_MS) { conversations.backupConversationIds(me) }
                ?: error("会話の一覧を読み込めませんでした")

        val previous = runCatching {
            val bytes = snapshot?.read(me) ?: return@runCatching null
            val plain = BackupCipher.open(bytes, secret) ?: return@runCatching null
            val json = String(plain, Charsets.UTF_8)
            val archive =
                BackupArchive.read(json)?.takeIf { it.owner == me } ?: return@runCatching null
            val root = org.json.JSONObject(json)
            Triple(
                archive,
                root.getJSONObject("checkpoints"),
                root.optJSONObject("skipped") ?: org.json.JSONObject(),
            )
        }
            .onFailure {
                net.rinowa.app.crypto.CryptoProblems.record("backup/snapshot-read", it)
            }
            .getOrNull()
        val checkpoints = org.json.JSONObject()
        val skipped = org.json.JSONObject()
        var skippedTotal = 0
        val entries = buildList {
            for (conversation in list) {
                checkOwner(me)
                val before = messages.backupCheckpoint(conversation)
                // 前回読めなかった件がある会話は、鍵が届いているかもしれないので読み直す。
                if (
                    previous?.second?.optString(conversation.value) == before &&
                        previous.third.optInt(conversation.value) == 0
                ) {
                    addAll(previous.first.entries.filter { it.conversationId == conversation })
                } else {
                    val exported = messages.exportAll(conversation, me)
                    check(
                        messages.backupCheckpoint(conversation) == before &&
                            (exported.entries.size + exported.skipped).toLong() ==
                                org.json.JSONArray(before).getLong(0) -
                                    org.json.JSONArray(before).getLong(1)
                    ) {
                        "履歴が更新されたため、次の保存で再試行します"
                    }
                    addAll(exported.entries)
                    if (exported.skipped > 0) {
                        skipped.put(conversation.value, exported.skipped)
                        skippedTotal += exported.skipped
                    }
                }
                checkpoints.put(conversation.value, before)
            }
        }
        // 全部読めないのは、古いメッセージではなく鍵の準備の失敗。空の書庫を成功にしない。
        check(entries.isNotEmpty() || skippedTotal == 0) { "履歴の暗号鍵を準備してから、バックアップを再試行してください" }
        check(entries.size <= 200_000) { "履歴が大きすぎるため保存できません" }
        if (
            onlyChanged &&
                previous != null &&
                previous.first.roomKeys != null &&
                previous.first.entries.size == entries.size &&
                previous.second.keys().asSequence().toSet() ==
                    checkpoints.keys().asSequence().toSet() &&
                checkpoints.keys().asSequence().all {
                    previous.second.optString(it) == checkpoints.getString(it)
                }
        ) {
            checkOwner(me)
            return@serialized Summary(
                list.size,
                entries.size,
                snapshot?.read(me)?.size ?: 0,
                skippedTotal,
            )
        }

        val archive =
            org.json
                .JSONObject(
                    BackupArchive.write(me, now(), entries, exportKeys?.invoke(me, String(secret)))
                )
                .put("checkpoints", checkpoints)
                .put("skipped", skipped)
                .toString()
                .toByteArray(Charsets.UTF_8)
        val sealed =
            try {
                require(archive.size <= 64 * 1024 * 1024 - 56) { "バックアップが大きすぎます" }
                BackupCipher.seal(archive, secret)
            } finally {
                archive.fill(0)
            }

        checkOwner(me)
        drive.upload(fileName(now()), sealed).getOrThrow()
        checkOwner(me)
        snapshot?.save(me, sealed)
        // 向こうに完全なファイルができてからにする。先に整理すると、持っている
        // バックアップを、送信に失敗するかもしれないものと引き換えにすることになる。
        drive
            .prune()
            // 報告はするが失敗にはしない。バックアップ自体はもう無事。古いファイルが
            // 残るのは他人のドライブの容量の話で、知る価値はあるが、成功した
            // バックアップを失敗にする理由にはならない。
            .onFailure { net.rinowa.app.crypto.CryptoProblems.record("backup/prune", it) }

        Summary(
            conversations = list.size,
            messages = entries.size,
            bytes = sealed.size,
            skipped = skippedTotal,
        )
    }

    /** すでにドライブにあるもの。新しい順。 */
    suspend fun available(): Result<List<DriveAppData.Item>> = drive.list()

    /**
     * 1件開いて、この端末の読める履歴に混ぜる。
     *
     * 失敗は画面に出せる文で返す。その場にいる人にとって意味のある違いは 「バックアップパスワードが違う」と「落とせなかった」で、分けているのはその2つ。
     */
    suspend fun restore(item: DriveAppData.Item, secret: CharArray): Result<Int> = serialized {
        val blob = drive.download(item.id).getOrThrow()
        val opened = BackupCipher.open(blob, secret) ?: error("バックアップパスワードが違うか、ファイルが壊れています")
        try {
            restoreVerifiedArchive(
                opened,
                owner = {
                    if (currentOwner == null)
                        BackupArchive.read(opened.toString(Charsets.UTF_8))?.owner
                    else currentOwner.invoke()
                },
                importKeys = { archive ->
                    archive.roomKeys?.let { importKeys?.invoke(archive.owner, it, String(secret)) }
                },
                merge = restored::merge,
            )
        } finally {
            opened.fill(0)
        }
    }

    private fun fileName(at: Long): String = "rinowa-v1-" + at + ".backup"

    private companion object {
        const val TAG = "Rinowa/backup"

        /**
         * 会話一覧は流し続けるクエリで、バックアップはそこから答えを1つ欲しい。
         *
         * 悪い回線での冷えた起動に足りる程度に長く、どうやっても駄目なときに 座り込まずそう言える程度に短く。
         */
        const val CONVERSATION_WAIT_MS = 20_000L
    }
}
