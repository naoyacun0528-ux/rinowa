package net.rinowa.app.data

import com.google.firebase.firestore.DocumentReference
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestoreException
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.QuerySnapshot
import kotlinx.coroutines.channels.ProducerScope
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.retryWhen
import kotlinx.coroutines.delay

/**
 * Firestore のリスナーを Flow にする。
 *
 * どの購読も同じ4行で始まり同じ1行で終わっていた。大事なのは最後の `remove()` で、 これを書き忘れたリスナーは画面を閉じても回線を掴んだまま残る。8か所に散らすと
 * 8回書き忘れる機会があるので、ここ1か所で面倒を見る。
 *
 * [emit] は購読側と同じ [ProducerScope] の上で走るので `trySend` がそのまま使える。 エラーの扱いは購読ごとに違う（黙って捨てる、呼び元へ返す、null
 * を流す）ので ここでは決めない。
 */
internal fun <T> Query.snapshotFlow(
    emit: ProducerScope<T>.(QuerySnapshot?, FirebaseFirestoreException?) -> Unit
): Flow<T> = callbackFlow {
    val registration =
        addSnapshotListener(com.google.firebase.firestore.MetadataChanges.INCLUDE) { snapshot, error
            ->
            if (error != null)
                net.rinowa.app.crypto.CryptoProblems.record("firestore/query-listener", error)
            emit(snapshot, error)
        }
    awaitClose { registration.remove() }
}

/** 1件の文書を見る版。 */
internal fun <T> DocumentReference.snapshotFlow(
    emit: ProducerScope<T>.(DocumentSnapshot?, FirebaseFirestoreException?) -> Unit
): Flow<T> = callbackFlow {
    val registration = addSnapshotListener { snapshot, error ->
        if (error != null)
            net.rinowa.app.crypto.CryptoProblems.record("firestore/document-listener", error)
        emit(snapshot, error)
    }
    awaitClose { registration.remove() }
}

/**
 * 一覧の購読。切れたらつなぎ直す。
 *
 * Firestore は、エラーを一度返した購読を二度と動かさない。放っておくと、画面は開いているのに
 * 何も届かなくなり、「1件も無い」と同じ見た目になる。
 */
internal fun <T> Query.documentsFlow(tag: String, map: (QuerySnapshot) -> T): Flow<T> =
    snapshotFlow<T> { snapshot, error ->
        if (error != null) {
            android.util.Log.w(tag, "listener failed", error)
            close(error)
        } else if (snapshot != null) trySend(map(snapshot))
    }
        .reconnecting()

/** 失敗で終わった流れを、間を空けて始め直す。間は1秒から1分まで広げる。 */
internal fun <T> Flow<T>.reconnecting(): Flow<T> = retryWhen { _, attempt ->
    delay(reconnectDelayMs(attempt))
    true
}

internal fun reconnectDelayMs(attempt: Long): Long = (1_000L shl attempt.coerceIn(0, 6).toInt()).coerceAtMost(60_000L)
