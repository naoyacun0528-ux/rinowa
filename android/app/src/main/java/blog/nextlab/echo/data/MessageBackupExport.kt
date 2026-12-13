package blog.nextlab.echo.data

import blog.nextlab.echo.backup.BackupArchive
import blog.nextlab.echo.backup.RestoredMessages
import blog.nextlab.echo.core.model.ConversationId
import blog.nextlab.echo.core.model.MessageContent
import blog.nextlab.echo.core.model.MessageId
import blog.nextlab.echo.core.model.MessageText
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.data.MessageRepository.Companion.EXPORT_PAGE_SIZE
import com.google.firebase.firestore.CollectionReference
import com.google.firebase.firestore.Query
import kotlinx.coroutines.tasks.await

/**
 * バックアップ用に、会話の全メッセージを開いて返す。
 *
 * 画面とは求めるものが逆（画面は新しい数件をすぐ、控えは全部を待ってでも）。
 * 読めないものが1件でもあれば中断し、完全な既存バックアップを保つ。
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
    ): List<BackupArchive.Entry> {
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

        return buildList {
            for (document in documents) {
                if (document.contains("retractedAt")) continue
                val senderId =
                    document.getString(RinowaDb.Messages.SENDER_ID)?.let(::UserId)
                        ?: error("バックアップの履歴が不正です")
                val sentAt =
                    document.getTimestamp(RinowaDb.Messages.SENT_AT)?.toDate()?.time
                        ?: error("バックアップの履歴が不正です")

                val content =
                    when (document.getString(RinowaDb.Messages.KIND)) {
                        RinowaDb.Messages.KIND_ENC -> {
                            val cipher =
                                document.getString(RinowaDb.Messages.CIPHERTEXT)
                                    ?: error("バックアップの履歴が不正です")
                            val plaintext = decrypt?.invoke(conversationId, me, senderId, cipher)
                            // 一度復元したものも持っていく。復元が片道にならないように。
                            plaintext?.let(MessageEnvelope::open)
                                ?: restored?.contentFor(me, conversationId, MessageId(document.id))
                                ?: error("履歴の暗号鍵を準備してから、バックアップを再試行してください")
                        }

                        RinowaDb.Messages.KIND_TEXT ->
                            MessageContent.Text(
                                MessageText(document.getString(RinowaDb.Messages.TEXT).orEmpty())
                            )

                        else ->
                            document.toMessage(me, emptyMap(), false)?.content?.takeIf {
                                it !is MessageContent.Locked
                            } ?: error("バックアップできない履歴があります")
                    }

                add(
                    BackupArchive.Entry(
                        conversationId = conversationId,
                        messageId = MessageId(document.id),
                        senderId = senderId,
                        sentAtMs = sentAt,
                        content = content,
                    )
                )
            }
        }
    }
}
