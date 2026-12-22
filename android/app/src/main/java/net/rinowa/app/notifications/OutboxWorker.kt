package net.rinowa.app.notifications

import android.content.Context
import androidx.work.*
import com.google.firebase.auth.FirebaseAuth
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import net.rinowa.app.RinowaApplication
import net.rinowa.app.core.model.UserId

/**
 * 送信を押した直後にアプリを閉じられたときの続き。
 *
 * ふつうは、これが動く前に送り終わっている。残っていたときだけ、Android がプロセスを起こして
 * [net.rinowa.app.data.SendQueue] に続きをさせる。渡すのはアカウントの id だけで、本文は渡さない。
 */
class OutboxWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val owner = inputData.getString("owner") ?: return Result.success()
        if (FirebaseAuth.getInstance().currentUser?.uid != owner) return Result.success()
        val queue = (applicationContext as? RinowaApplication)?.services?.messages?.outbox ?: return Result.success()
        queue.resume(UserId(owner))
        val done = withTimeoutOrNull(WAIT_MS) { while (!queue.idle()) delay(500) }
        return if (done != null || runAttemptCount >= 5) Result.success() else Result.retry()
    }

    companion object {
        private const val WAIT_MS = 4 * 60_000L

        fun schedule(context: Context, owner: UserId) {
            val request =
                OneTimeWorkRequestBuilder<OutboxWorker>()
                    .setInputData(workDataOf("owner" to owner.value))
                    .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                    .setInitialDelay(15, TimeUnit.SECONDS)
                    .setBackoffCriteria(BackoffPolicy.LINEAR, 30, TimeUnit.SECONDS)
                    .build()
            WorkManager.getInstance(context)
                .enqueueUniqueWork("outbox:${owner.value}", ExistingWorkPolicy.REPLACE, request)
        }
    }
}
