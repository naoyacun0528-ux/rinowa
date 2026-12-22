package net.rinowa.app.data

import androidx.compose.runtime.Immutable
import net.rinowa.app.core.analytics.FeedbackCategory
import net.rinowa.app.core.model.UserId
import com.google.firebase.firestore.AggregateSource
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Query
import java.security.MessageDigest
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.tasks.await

@Immutable
data class FeedbackItem(
    val id: String,
    val title: String,
    val body: String,
    val category: FeedbackCategory,
    val createdAtMs: Long,
    val voteCount: Int,
    val votedByMe: Boolean,
    val mine: Boolean,
)

/**
 * フィードバックの匿名識別子。
 *
 * 投稿や投票の一覧は全利用者から読めるため、生の uid を置くと利用者の列挙に使われる。
 * 投稿 ID を混ぜた SHA-256 にすることで、uid の逆算も、別々の投稿・投票を同一人物と
 * 紐づけることもできない形を保つ（firestore.rules の feedbackAuthorHash / feedbackVoteHash と一致）。
 */
internal object FeedbackIdentity {
    fun authorHash(feedbackId: String, uid: String): String =
        sha256Hex("rinowa-feedback-author-v1:$feedbackId:$uid")

    fun voteHash(feedbackId: String, uid: String): String =
        sha256Hex("rinowa-feedback-vote-v1:$feedbackId:$uid")

    private fun sha256Hex(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return buildString(digest.size * 2) {
            for (byte in digest) {
                val value = byte.toInt() and 0xff
                append(HEX[value ushr 4])
                append(HEX[value and 0x0f])
            }
        }
    }

    private const val HEX = "0123456789abcdef"
}

/**
 * フィードバックと、それへの投票。
 *
 * ここが、利用者の書いた文章を保存して開発者が読む唯一の場所。
 *
 * docs/PRIVACY_PRINCIPLES.md の穴ではなく、原則が引いている線そのもの。
 * メッセージの本文は*他人に向けて*書かれ、Rinowa は読まずに運ぶ。フィードバックは
 * *開発者に向けて*、そう書いてある画面で、意図して書かれる。意図が違えば規則も違う。
 *
 * その線は、ぼかさない限りでしか意味を持たない。なのでフィードバックの文章は
 * Firestore へ行き、他のどこへも行かない。計測に渡るのは長さだけ。
 * docs/ANALYTICS_SCHEMA.md §6。
 */
class FeedbackRepository(private val db: FirebaseFirestore) {

    private val collection get() = db.collection(RinowaDb.Feedback.COLLECTION)

    suspend fun submit(
        author: UserId,
        title: String,
        body: String,
        category: FeedbackCategory,
    ): Result<String> = runCatching {
        val cleanTitle = title.trim().take(RinowaDb.Feedback.MAX_TITLE_LENGTH)
        val cleanBody = body.trim().take(RinowaDb.Feedback.MAX_BODY_LENGTH)
        require(cleanTitle.isNotEmpty())

        // 文書 ID を先に採番し、投稿ごとに異なる匿名ハッシュを作って書き込む。
        val document = collection.document()
        document.set(
            mapOf(
                RinowaDb.Feedback.AUTHOR_HASH to FeedbackIdentity.authorHash(document.id, author.value),
                RinowaDb.Feedback.TITLE to cleanTitle,
                RinowaDb.Feedback.BODY to cleanBody,
                RinowaDb.Feedback.CATEGORY to category.wireName,
                RinowaDb.Feedback.CREATED_AT to FieldValue.serverTimestamp(),
            ),
        ).await()
        document.id
    }

    /**
     * 投稿された全部を新しい順に、投票数付きで。
     *
     * 投票数はドキュメントのカウンタ項目ではなく、項目ごとの集計クエリから取る。
     * カウンタにすると投票する全員が書き込めることになり、つまり誰でも好きな値を
     * 書ける。誰も信じられない数字は、クエリが1つ増えるより悪い。
     */
    suspend fun list(me: UserId): Result<List<FeedbackItem>> = runCatching {
        val documents = collection
            .orderBy(RinowaDb.Feedback.CREATED_AT, Query.Direction.DESCENDING)
            .limit(MAX_ITEMS)
            .get().await()
            .documents

        // 1件ずつ3回の往復を待つと、投稿が増えるほど開かなくなる。まとめて聞く。
        coroutineScope { documents.map { document -> async {
            val votes = document.reference.collection(RinowaDb.Feedback.VOTES)
            // swallow-ok: 読めなかった投票数は0として出す。一覧は使えるままで、
            // 投票そのものは報告のある submit() を通る。
            val count = runCatching {
                votes.count().get(AggregateSource.SERVER).await().count.toInt()
            }.getOrDefault(0)
            val voteKey = FeedbackIdentity.voteHash(document.id, me.value)
            // swallow-ok: 上と同じ。「不明」は「未投票」と同じ見た目になり、
            // 押せば報告のある経路を通って表示も直る。
            val mineVote = runCatching {
                votes.document(voteKey).get().await().exists() ||
                    votes.document(me.value).get().await().exists()
            }.getOrDefault(false)

            val expectedAuthor = FeedbackIdentity.authorHash(document.id, me.value)
            val isMine =
                document.getString(RinowaDb.Feedback.AUTHOR_HASH) == expectedAuthor ||
                    document.getString(RinowaDb.Feedback.AUTHOR_ID) == me.value
            FeedbackItem(
                id = document.id,
                title = document.getString(RinowaDb.Feedback.TITLE).orEmpty(),
                body = document.getString(RinowaDb.Feedback.BODY).orEmpty(),
                category = categoryOf(document.getString(RinowaDb.Feedback.CATEGORY)),
                createdAtMs = document.getTimestamp(RinowaDb.Feedback.CREATED_AT)
                    ?.toDate()?.time ?: 0L,
                voteCount = count,
                votedByMe = mineVote,
                mine = isMine,
            )
        } }.awaitAll() }.sortedWith(compareByDescending<FeedbackItem> { it.voteCount }.thenByDescending { it.createdAtMs })
    }

    /** @return 変更後の投票の状態。 */
    suspend fun toggleVote(me: UserId, feedbackId: String): Result<Boolean> = runCatching {
        val votes = collection.document(feedbackId).collection(RinowaDb.Feedback.VOTES)
        val hashed = votes.document(FeedbackIdentity.voteHash(feedbackId, me.value))
        if (hashed.get().await().exists()) {
            hashed.delete().await()
            return@runCatching false
        }
        // 移行前に生の uid で入れた票があれば、そちらを取り消す。
        val legacy = votes.document(me.value)
        if (legacy.get().await().exists()) {
            legacy.delete().await()
            return@runCatching false
        }
        hashed.set(mapOf(RinowaDb.Feedback.VOTE_CREATED_AT to FieldValue.serverTimestamp())).await()
        true
    }

    suspend fun withdraw(feedbackId: String): Result<Unit> = runCatching {
        collection.document(feedbackId).delete().await()
    }

    private fun categoryOf(wire: String?): FeedbackCategory =
        FeedbackCategory.entries.firstOrNull { it.wireName == wire } ?: FeedbackCategory.Other

    private companion object {
        const val MAX_ITEMS = 200L
    }
}
