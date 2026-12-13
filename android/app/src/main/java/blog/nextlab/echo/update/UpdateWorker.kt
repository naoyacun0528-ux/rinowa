package blog.nextlab.echo.update

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import blog.nextlab.echo.BuildConfig
import blog.nextlab.echo.calls.CallPresence
import blog.nextlab.echo.notifications.ActiveConversation
import java.util.concurrent.TimeUnit

/** いまの端末の状態を読む。 */
internal fun readUpdateConditions(context: Context): UpdateConditions {
    val connectivity = context.getSystemService(ConnectivityManager::class.java)
    val capabilities = connectivity?.activeNetwork?.let(connectivity::getNetworkCapabilities)
    val battery = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
    val level = battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
    val scale = battery?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
    val status = battery?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
    val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
    return UpdateConditions(
        currentVersionCode = BuildConfig.VERSION_CODE,
        unmetered = capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == true,
        batteryLow = level >= 0 && scale > 0 && level * 100 / scale < 15 && !charging,
        appInForeground = ActiveConversation.isForeground(),
        callActive = CallPresence.hangUp != null,
    )
}

/**
 * 裏で、新しい版を見に行く。見つけたら、設定と回線が許すかぎり取得し、背面にいるときに入れる。
 * 取得できなかった・入れられなかったときは、通知で知らせる（同じ版につき1回）。
 */
class UpdateWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        if (!BuildConfig.IN_APP_UPDATE) return Result.success()
        val context = applicationContext
        val store = UpdateStore(context)
        val updater = AppUpdater(context, store)
        val found =
            try {
                updater.check()
            } catch (failure: UpdateFailure) {
                // 通信できなかった。あとでもう一度。
                return Result.retry()
            }
        val manifest = (found as? AppUpdater.CheckResult.Available)?.manifest ?: return Result.success()

        val preferences = store.preferences()
        val now = readUpdateConditions(context)
        if (!UpdatePolicy.mayDownload(manifest, preferences, now)) {
            // 取らない理由（設定が切、従量制の回線）がある。知らせるだけにする。
            UpdateNotifier.available(context, manifest, store)
            return Result.success()
        }
        val file =
            try {
                updater.downloaded(manifest) ?: updater.download(manifest)
            } catch (failure: UpdateFailure) {
                store.setFailure(failure.code)
                return if (failure.code == "network") Result.retry() else Result.success()
            }
        store.setFailure(null)
        val ready = readUpdateConditions(context)
        if (UpdatePolicy.mayInstall(manifest, preferences, ready, userRequested = false) && updater.canInstall()) {
            try {
                updater.install(file)
            } catch (failure: UpdateFailure) {
                store.setFailure(failure.code)
                UpdateNotifier.available(context, manifest, store)
            }
        } else {
            UpdateNotifier.available(context, manifest, store)
        }
        return Result.success()
    }
}

object UpdateScheduler {
    private const val NAME = "rinowa-app-update"

    /** 6時間おき。通信できて、電池が少なくないときだけ。 */
    fun schedule(context: Context) {
        if (!BuildConfig.IN_APP_UPDATE) return
        val request =
            PeriodicWorkRequestBuilder<UpdateWorker>(6, TimeUnit.HOURS)
                .setConstraints(
                    Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).setRequiresBatteryNotLow(true).build()
                )
                .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(NAME, ExistingPeriodicWorkPolicy.KEEP, request)
    }
}
