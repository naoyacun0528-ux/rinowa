package net.rinowa.app.data

import net.rinowa.app.backup.BackupArchive
import net.rinowa.app.backup.RestoredMessages
import net.rinowa.app.core.model.ConversationId
import net.rinowa.app.core.model.MessageContent
import net.rinowa.app.core.model.MessageId
import net.rinowa.app.core.model.MessageText
import net.rinowa.app.core.model.UserId
import net.rinowa.app.data.MessageRepository.Companion.EXPORT_PAGE_SIZE
import com.google.firebase.firestore.CollectionReference
import com.google.firebase.firestore.Query
import kotlinx.coroutines.tasks.await

/**
 * バックアップ用に、会話の全メッセージを開いて返す。
 *
 * 画面とは求めるものが逆（画面は新しい数件をすぐ、控えは全部を待ってでも）。
 * この端末で読めないもの（鍵が無い、形が壊れている）は飛ばして、件数を返す。
 */
internal class MessageBackupExport(
    private val messages: (ConversationId) -> CollectionReference,
    private val decrypt: (suspend (ConversationId, UserId, UserId, String) -> String?)?,
    private val restored: RestoredMessages?,
) {
    /** 件数をまとめて確かめ、古いメッセージの取り消しや削除も見つける。 */
    suspend fun checkpoint(conversationId: ConversationId): String {
        val rows = messages(conversationId)
        val total =
            rows.count().get(com.google.firebase.firestore.AggregateSource.SERVER).await().count
        val retracted =
            rows
                .whereGreaterThan("retractedAt", com.google.firebase.Timestamp(0, 0))
                .count()
                .get(com.google.firebase.firestore.AggregateSource.SERVER)
                .await()
                .count
        val last =
            rows
                .orderBy("sentAt", Query.Direction.DESCENDING)
                .limit(1)
                .get(com.google.firebase.firestore.Source.SERVER)
                .await()
                .documents
                .firstOrNull()
        val at = last?.getTimestamp("sentAt")
        return org.json
            .JSONArray(
                listOf(total, retracted, last?.id.orEmpty(), at?.seconds ?: 0, at?.nanoseconds ?: 0)
            )
            .toString()
    }

    suspend fun exportAll(
        conversationId: ConversationId,
        me: UserId,
    ): BackupArchive.Exported {
        val documents = buildList {
            var request =
                messages(conversationId)
                    .orderBy(RinowaDb.Messages.SENT_AT, Query.Direction.ASCENDING)
                    .limit(EXPORT_PAGE_SIZE)
            while (true) {
                val page = request.get(com.google.firebase.firestore.Source.SERVER).await()
                addAll(page.documents)
                check(size <= 200_000) { "会話が大きすぎるため、バックアップを保存できませんでした" }
                if (page.size() < EXPORT_PAGE_SIZE) break
                request = request.startAfter(page.documents.last())
            }
        }

        var skipped = 0
        val entries = buildList {
            for (document in documents) {
                if (document.contains("retractedAt")) continue
                val entry = entryOf(conversationId, me, document)
                if (entry == null) skipped++ else add(entry)
            }
        }
        return BackupArchive.Exported(entries, skipped)
    }

    /** 1件を書庫の形にする。この端末で読めなければ null。 */
    private suspend fun entryOf(
        conversationId: ConversationId,
        me: UserId,
        document: com.google.firebase.firestore.DocumentSnapshot,
    ): BackupArchive.Entry? {
        val senderId = document.getString(RinowaDb.Messages.SENDER_ID)?.let(::UserId) ?: return null
        val sentAt = document.getTimestamp(RinowaDb.Messages.SENT_AT)?.toDate()?.time ?: return null

        val content =
            when (document.getString(RinowaDb.Messages.KIND)) {
                RinowaDb.Messages.KIND_ENC -> {
                    val cipher = document.getString(RinowaDb.Messages.CIPHERTEXT) ?: return null
                    checkNotNull(decrypt) { "履歴の暗号鍵を準備してから、バックアップを再試行してください" }
                    val plaintext = decrypt.invoke(conversationId, me, senderId, cipher)
                    // 一度復元したものも持っていく。復元が片道にならないように。
                    plaintext?.let(MessageEnvelope::open)
                        ?: restored?.contentFor(me, conversationId, MessageId(document.id))
                        ?: return null
                }

                RinowaDb.Messages.KIND_TEXT ->
                    MessageContent.Text(
                        MessageText(document.getString(RinowaDb.Messages.TEXT).orEmpty())
                    )

                else ->
                    document.toMessage(me, emptyMap(), false)?.content?.takeIf {
                        it !is MessageContent.Locked
                    } ?: return null
            }

        return BackupArchive.Entry(
            conversationId = conversationId,
            messageId = MessageId(document.id),
            senderId = senderId,
            sentAtMs = sentAt,
            content = content,
        )
    }
}
