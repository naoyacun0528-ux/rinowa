package blog.nextlab.echo.backup

import android.content.Context
import blog.nextlab.echo.core.model.ConversationId
import blog.nextlab.echo.core.model.MessageContent
import blog.nextlab.echo.core.model.MessageId
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.data.AccountRetirement
import blog.nextlab.echo.data.MessageEnvelope
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONObject

/** 復元履歴はアカウント別にTinkで保護する。復元してもサーバーへ再送しない。 */
class RestoredMessages(private val context: Context) {
    private val cipher = blog.nextlab.echo.data.LocalDataCipher(context)
    private val retirement = AccountRetirement(context)
    private val directory = File(context.filesDir, "restored-history")
    private val buckets = mutableMapOf<UserId, Map<String, String>>()
    private val revisions = MutableStateFlow(0)
    val revision: StateFlow<Int> = revisions

    private fun file(owner: UserId): File {
        val name =
            MessageDigest.getInstance("SHA-256").digest(owner.value.toByteArray()).joinToString(
                ""
            ) {
                "%02x".format(it)
            }
        return File(directory, "$name.json")
    }

    private fun read(source: File, owner: UserId): Map<String, String> {
        val root = JSONObject(cipher.open(source.readText(), "restored:${owner.value}"))
        return root.keys().asSequence().associateWith { key ->
            val envelope = root.get(key) as? String ?: error("invalid_restored_history")
            check(MessageEnvelope.open(envelope) != null) { "invalid_restored_history" }
            envelope
        }
    }

    private fun load(owner: UserId): Map<String, String> =
        buckets.getOrPut(owner) {
            val target = file(owner)
            if (target.exists())
                read(target, owner).also { rows ->
                    if (
                        !target.readText().startsWith(blog.nextlab.echo.data.LocalDataCipher.PREFIX)
                    )
                        persist(owner, rows)
                }
            // 古い共通のファイルには持ち主が無い。中身をどのアカウントにも見せず、割り当てずに残す。
            // 確かめたバックアップがあれば、正しい持ち主に戻せる。
            else emptyMap()
        }

    @Synchronized
    fun contentFor(owner: UserId, conversation: ConversationId, id: MessageId): MessageContent? {
        if (retirement.retired(owner)) return null
        // 読めないファイルを上書きしない。失敗はバックアップの復元の側で知らせる。
        val envelope =
            runCatching {
                    load(owner).let { it[conversation.value + "\u0000" + id.value] ?: it[id.value] }
                }
                .onFailure {
                    blog.nextlab.echo.crypto.CryptoProblems.record("restored-history/read", it)
                }
                .getOrNull() ?: return null
        return MessageEnvelope.open(envelope)
    }

    @Synchronized
    fun merge(archive: BackupArchive.Parsed) {
        check(!retirement.retired(archive.owner)) { "account_deleted" }
        val rows =
            try {
                load(archive.owner).toMutableMap()
            } catch (failure: Exception) {
                // 検証済みの完全な書庫から復元するときだけ、不正な旧ファイルを退避して再作成する。
                blog.nextlab.echo.crypto.CryptoProblems.record(
                    "restored-history/quarantine",
                    failure,
                )
                val target = file(archive.owner)
                check(
                    !target.exists() ||
                        target.renameTo(
                            File(directory, target.name + ".damaged-" + System.currentTimeMillis())
                        )
                )
                mutableMapOf()
            }
        archive.entries.forEach {
            rows.remove(
                it.messageId.value
            ) // 完全な記録を戻したら、持ち主の無い古い別名は使わなくする。
            rows[it.conversationId.value + "\u0000" + it.messageId.value] =
                MessageEnvelope.seal(it.content)
        }
        persist(archive.owner, rows)
        buckets[archive.owner] = rows
        revisions.value++
    }

    @Synchronized
    fun erase(owner: UserId) {
        buckets.remove(owner)
        val target = file(owner)
        directory
            .listFiles()
            ?.filter { it.name == target.name || it.name.startsWith(target.name + ".") }
            ?.forEach { check(it.delete() || !it.exists()) { "history_cleanup_failed" } }
        // 持ち主の無い古い残りも消す。別のアカウントに出てきてはいけない。
        context.filesDir
            .listFiles()
            ?.filter { it.name.startsWith("restored-history.json") }
            ?.forEach { check(it.delete() || !it.exists()) { "legacy_history_cleanup_failed" } }
        revisions.value++
    }

    @Synchronized
    fun forget(owner: UserId) {
        buckets.remove(owner)
        revisions.value++
    }

    private fun persist(owner: UserId, rows: Map<String, String>) {
        check(directory.mkdirs() || directory.isDirectory)
        val target = file(owner)
        val temp = File(directory, target.name + ".writing")
        val root = JSONObject()
        rows.forEach { (id, value) -> root.put(id, value) }
        try {
            val sealed =
                cipher.seal(root.toString(), "restored:${owner.value}").toByteArray(Charsets.UTF_8)
            FileOutputStream(temp).use { out ->
                out.write(sealed)
                out.flush()
                out.fd.sync()
            }
            check(temp.renameTo(target)) { "history_save_failed" }
        } finally {
            temp.delete()
        }
    }
}
