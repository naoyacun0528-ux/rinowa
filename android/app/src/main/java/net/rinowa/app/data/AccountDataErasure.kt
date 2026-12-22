package net.rinowa.app.data

import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.Source
import kotlinx.coroutines.tasks.await
import net.rinowa.app.core.model.UserId

/**
 * サーバーにある、このアカウントのデータを消す。アカウント本体を消す直前に呼ぶ。
 *
 * 途中で止まっても、もう一度押せば続きから終わる。すでに無いものは、無いままで成功とみなす。
 * 相手の手元にある履歴は消えない（画面にもそう書いてある）。
 */
internal class AccountDataErasure(private val db: FirebaseFirestore) {

    /** @param eraseDevices 端末の鍵と通知の登録をサーバーで消す。ほかを消し終えてから呼ぶ。 */
    suspend fun erase(me: UserId, eraseDevices: suspend () -> Unit) {
        val account = db.collection(RinowaDb.Users.COLLECTION).document(me.value)
        val chats =
            db.collection(RinowaDb.Conversations.COLLECTION)
                .whereArrayContains(RinowaDb.Conversations.MEMBER_IDS, me.value)
                .get(Source.SERVER)
                .await()
        for (chat in chats.documents)
            chat.reference
                .update(
                    mapOf(
                        RinowaDb.Conversations.MEMBER_IDS to FieldValue.arrayRemove(me.value),
                        RinowaDb.Conversations.UPDATED_AT to FieldValue.serverTimestamp(),
                    )
                )
                .await()

        val code = account.get(Source.SERVER).await().getString(RinowaDb.Users.INVITE_CODE)
        if (!code.isNullOrBlank()) {
            // 無い文書を消そうとすると Rules に断られ、やり直しがここで止まる。
            val invite = db.collection(RinowaDb.InviteCodes.COLLECTION).document(code)
            if (invite.get(Source.SERVER).await().getString(RinowaDb.InviteCodes.UID) == me.value)
                invite.delete().await()
        }

        deleteAll(
            db.collection(RinowaDb.Stickers.COLLECTION)
                .whereEqualTo(RinowaDb.Stickers.OWNER_ID, me.value)
        )
        for (name in listOf(RinowaDb.Users.SETTINGS, RinowaDb.Users.STICKER_LIBRARY, "toDevice"))
            deleteAll(account.collection(name))
        account
            .collection(RinowaDb.Users.PUBLIC)
            .document(RinowaDb.Users.PUBLIC_PHOTO_DOC)
            .delete()
            .await()
        eraseDevices()
        account.delete().await()
    }

    private suspend fun deleteAll(query: Query) {
        for (rows in query.get(Source.SERVER).await().documents.chunked(400)) {
            val batch = db.batch()
            rows.forEach { batch.delete(it.reference) }
            batch.commit().await()
        }
    }
}
