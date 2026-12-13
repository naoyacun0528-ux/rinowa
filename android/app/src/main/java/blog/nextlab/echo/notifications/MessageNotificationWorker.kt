package blog.nextlab.echo.notifications

import android.content.Context
import android.os.Build
import androidx.work.*
import blog.nextlab.echo.RinowaApplication
import blog.nextlab.echo.auth.AuthState
import blog.nextlab.echo.core.model.ConversationId
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.data.MessageRepository
import com.google.firebase.auth.FirebaseAuth
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/** 通知の取得をプロセス寿命から切り離す。永続キューに本文・暗号鍵は入れない。 */
class MessageNotificationWorker(context: Context, parameters: WorkerParameters) :
    CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val owner = inputData.getString("owner") ?: return Result.success()
        val conversation = inputData.getString("conversation") ?: return Result.success()
        val ticket = inputData.getString("ticket") ?: return Result.success()
        val prefs = preferences(applicationContext)
        val key = slot(owner, conversation)
        fun eligible() =
            !isStopped &&
                prefs.getString(key, null) == ticket &&
                FirebaseAuth.getInstance().currentUser?.uid == owner &&
                !ActiveConversation.isOpen(conversation)
        if (!eligible()) return Result.success()
        val title = inputData.getString("title").orEmpty().ifBlank { "Rinowa" }
        val started = inputData.getLong("createdAt", 0)
        // 復号できない通知は再試行するが、古い通知をいつまでも鳴らさない。
        // 上限に達しても本文なしの代替通知は出さない。
        if (System.currentTimeMillis() - started > 30 * 60_000L) {
            blog.nextlab.echo.crypto.CryptoProblems.record(
                "notification/key-timeout",
                IllegalStateException("notification_expired"),
            )
            synchronized(MessageNotificationWorker::class.java) {
                if (prefs.getString(key, null) == ticket) prefs.edit().remove(key).apply()
            }
            return Result.success()
        }
        val services =
            (applicationContext as? RinowaApplication)?.services
                ?: return if (runAttemptCount < 6) Result.retry()
                else {
                    blog.nextlab.echo.crypto.CryptoProblems.record(
                        "notification/services",
                        IllegalStateException("services_unavailable"),
                    )
                    Result.failure()
                }
        val retry =
            deliverNotification(
                eligible = ::eligible,
                bodyAllowed = {
                    inputData.getBoolean("showBody", true) &&
                        services.settings.localNotificationShowsBody()
                },
                show = { body, quiet ->
                    synchronized(MessageNotificationWorker::class.java) {
                        if (eligible())
                            RinowaMessagingService.show(
                                applicationContext,
                                conversation,
                                title,
                                if (services.settings.localNotificationShowsBody()) body
                                else "メッセージが届きました",
                                quiet,
                            )
                    }
                },
                waitForKeys = { delay(750) },
                lookup = {
                    try {
                        if ((services.auth.state.value as? AuthState.SignedIn)?.user?.uid != owner)
                            NotificationBody.Pending
                        else
                            when (
                                val latest =
                                    services.messages.newestForNotification(
                                        ConversationId(conversation),
                                        UserId(owner),
                                        inputData.getString("message"),
                                    )
                            ) {
                                MessageRepository.NotificationLookup.Pending ->
                                    NotificationBody.Pending
                                MessageRepository.NotificationLookup.Suppressed ->
                                    NotificationBody.Suppressed
                                is MessageRepository.NotificationLookup.Ready ->
                                    if (
                                        (!inputData.getString("sender").isNullOrBlank() &&
                                            latest.message.senderId.value !=
                                                inputData.getString("sender")) ||
                                            (!inputData.getString("message").isNullOrBlank() &&
                                                latest.message.messageId !=
                                                    inputData.getString("message"))
                                    )
                                        NotificationBody.Suppressed
                                    else NotificationBody.Ready(latest.message.body)
                            }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (failure: Exception) {
                        blog.nextlab.echo.crypto.CryptoProblems.record(
                            "notification/preview",
                            failure,
                        )
                        NotificationBody.Pending
                    }
                },
            )
        if (retry)
            blog.nextlab.echo.crypto.CryptoProblems.record(
                "notification/retry",
                IllegalStateException("preview_pending"),
            )
        else prefs.edit().remove("shown:$ticket").apply()
        return if (retry) Result.retry() else Result.success()
    }

    companion object {
        // rename-ok: Introduced after the product rename; no former preference file exists.
        private fun preferences(context: Context) =
            context.getSharedPreferences("rinowa_notification_jobs", Context.MODE_PRIVATE)

        private fun slot(owner: String, conversation: String) = "$owner:$conversation"

        private fun work(owner: String, conversation: String) =
            "notification:${slot(owner, conversation)}"

        fun enqueue(
            context: Context,
            owner: String,
            conversation: String,
            title: String,
            sender: String?,
            message: String?,
            showBody: Boolean,
            sentAt: Long,
        ) {
            val prefs = preferences(context)
            val key = slot(owner, conversation)
            synchronized(MessageNotificationWorker::class.java) {
                if (blog.nextlab.echo.data.AccountRetirement(context).retired(UserId(owner))) return
                if (sentAt > 0 && sentAt < prefs.getLong("time:$key", 0L)) return
                if (!message.isNullOrBlank() && prefs.getString("message:$key", null) == message)
                    return
                val old = prefs.getString(key, null)
                val ticket = UUID.randomUUID().toString()
                prefs
                    .edit()
                    .putString(key, ticket)
                    .putString("message:$key", message)
                    .putLong("time:$key", maxOf(sentAt, prefs.getLong("time:$key", 0L)))
                    .apply()
                if (old != null) prefs.edit().remove("shown:$old").apply()
                val data =
                    workDataOf(
                        "owner" to owner,
                        "conversation" to conversation,
                        "title" to title,
                        "sender" to sender,
                        "message" to message,
                        "ticket" to ticket,
                        "showBody" to showBody,
                        "createdAt" to System.currentTimeMillis(),
                    )
                val request =
                    OneTimeWorkRequestBuilder<MessageNotificationWorker>()
                        .setInputData(data)
                        .setBackoffCriteria(BackoffPolicy.LINEAR, 10, TimeUnit.SECONDS)
                // Android 8〜11では、速報ジョブが別の前面通知を要求するため通常ジョブを使う。
                if (Build.VERSION.SDK_INT >= 31)
                    request.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                WorkManager.getInstance(context)
                    .enqueueUniqueWork(
                        work(owner, conversation),
                        ExistingWorkPolicy.REPLACE,
                        request.build(),
                    )
            }
        }

        fun eraseAccount(context: Context, owner: String) =
            synchronized(MessageNotificationWorker::class.java) {
                val prefs = preferences(context)
                val edit = prefs.edit()
                for (key in prefs.all.keys) {
                    val raw = key.removePrefix("message:").removePrefix("time:")
                    if (!raw.startsWith("$owner:")) continue
                    if (key == raw) {
                        prefs.getString(key, null)?.let { edit.remove("shown:$it") }
                        WorkManager.getInstance(context).cancelUniqueWork("notification:$raw")
                    }
                    edit.remove(key)
                }
                check(edit.commit())
                android.app.NotificationManager::class.java.let {
                    context.getSystemService(it)?.cancelAll()
                }
            }

        fun dismiss(context: Context, conversation: String) {
            val owner = FirebaseAuth.getInstance().currentUser?.uid ?: return
            val prefs = preferences(context)
            val key = slot(owner, conversation)
            synchronized(MessageNotificationWorker::class.java) {
                prefs.getString(key, null)?.let { prefs.edit().remove("shown:$it").apply() }
                prefs.edit().remove(key).apply()
                WorkManager.getInstance(context).cancelUniqueWork(work(owner, conversation))
            }
        }
    }
}
