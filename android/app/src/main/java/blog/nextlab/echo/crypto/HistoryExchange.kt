package blog.nextlab.echo.crypto

import blog.nextlab.echo.core.model.UserId
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull

/** 履歴同期の通信と監視。UIや暗号SDKにFirestoreの文書構造を持ち込まない。 */
internal class HistoryExchange(db: FirebaseFirestore, owner: UserId) {
    private val account = db.collection("users").document(owner.value)
    private val settings = account.collection("settings")

    suspend fun publish(device: String, request: String, curve: String) {
        settings
            .document("history-sync-$device")
            .set(
                mapOf(
                    "kind" to HistoryParts.KIND,
                    "device" to device,
                    "request" to request,
                    "curve25519" to curve,
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            )
            .await()
    }

    /** このアカウントに、自分以外の暗号端末があるか。無ければ履歴を渡す相手がいない。 */
    suspend fun hasOtherDevices(device: String): Boolean =
        account.collection("cryptoDevices").get().await().documents.any { it.id != device }

    suspend fun pending(device: String, sent: Map<String, String>): List<HistoryRequest> =
        settings
            .whereEqualTo("kind", HistoryParts.KIND)
            .get()
            .await()
            .documents
            .mapNotNull { row ->
                val target = row.getString("device") ?: return@mapNotNull null
                val request = row.getString("request") ?: return@mapNotNull null
                val curve = row.getString("curve25519") ?: return@mapNotNull null
                if (
                    target == device ||
                        target.length !in 1..100 ||
                        request.length !in 1..100 ||
                        curve.length !in 32..100 ||
                        sent[target] == request ||
                        (row.getTimestamp("createdAt")?.toDate()?.time ?: 0) <=
                            System.currentTimeMillis() - 7 * 86400000L
                )
                    null
                else HistoryRequest(target, request, curve)
            }
            .take(100)

    suspend fun run(engine: CryptoEngine) = coroutineScope {
        val signals = Channel<Unit>(Channel.CONFLATED)
        val listeners =
            listOf(
                    settings.whereEqualTo("kind", HistoryParts.KIND),
                    // 受信箱は、この端末宛ての封筒だけを見張る。
                    //
                    // 以前は受信箱の全体を見張っていた。ここは「何か変わった」という合図だけが要るのに、
                    // 全部の文書（放置された端末宛てを含め、実機で1700件以上）を端末内の保存へ読み込み、
                    // 起動のたびに数秒〜十数秒、Firestore の作業用スレッドをふさいでいた。そのスレッドは
                    // サーバーへの書き込みも受け持つので、最初の送信の確認や更新まで遅れていた。
                    account.collection("toDevice").whereEqualTo("recipientDeviceId", engine.deviceId),
                    account.collection("cryptoDevices"),
                )
                .map { query ->
                    query.addSnapshotListener { _, error ->
                        if (error != null) CryptoProblems.record("history/listener", error)
                        signals.trySend(Unit)
                    }
                }
        signals.trySend(Unit)
        var retry = false
        try {
            while (currentCoroutineContext().isActive) {
                // 成功後は変更通知だけを待つ。通信失敗時だけ再試行のタイマーを使う。
                if (retry) withTimeoutOrNull(30_000) { signals.receive() } else signals.receive()
                try {
                    engine.synchronizeHistory()
                    retry = false
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (failure: Exception) {
                    CryptoProblems.record("history/synchronize", failure)
                    retry = true
                }
            }
        } finally {
            listeners.forEach { it.remove() }
            signals.close()
        }
    }
}
