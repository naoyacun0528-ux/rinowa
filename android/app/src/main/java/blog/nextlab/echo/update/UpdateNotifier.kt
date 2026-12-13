package blog.nextlab.echo.update

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import blog.nextlab.echo.MainActivity
import blog.nextlab.echo.R

/** 更新についての通知。静かな通知（音・振動なし）で、同じ版を何度も出さない。 */
object UpdateNotifier {
    private const val CHANNEL = "app_update"
    private const val ID_AVAILABLE = 0x0EC2
    private const val ID_CONFIRM = 0x0EC3

    private fun ensureChannel(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL) != null) return
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "アプリの更新", NotificationManager.IMPORTANCE_LOW))
    }

    private fun open(context: Context): PendingIntent =
        PendingIntent.getActivity(
            context,
            0,
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    /** 新しい版がある。自動で入れられないとき（設定が切、従量制の回線、前面にいる、など）に1回だけ。 */
    fun available(context: Context, manifest: UpdateManifest, store: UpdateStore) {
        if (store.notifiedVersion() >= manifest.versionCode) return
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
                    PackageManager.PERMISSION_GRANTED
        )
            return
        ensureChannel(context)
        val notification =
            NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(context.getString(R.string.update_available_title, manifest.versionName))
                .setContentText(context.getString(R.string.update_available_body))
                .setContentIntent(open(context))
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .build()
        NotificationManagerCompat.from(context).notify(ID_AVAILABLE, notification)
        store.markNotified(manifest.versionCode)
    }

    /** Android が確認の画面を求めた。裏では画面を出せないので、押せば出る通知にする。 */
    fun confirm(context: Context, confirmation: Intent) {
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
                    PackageManager.PERMISSION_GRANTED
        )
            return
        ensureChannel(context)
        val pending =
            PendingIntent.getActivity(
                context,
                ID_CONFIRM,
                confirmation,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        val notification =
            NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(context.getString(R.string.update_confirm_title))
                .setContentText(context.getString(R.string.update_confirm_body))
                .setContentIntent(pending)
                .setAutoCancel(true)
                .build()
        NotificationManagerCompat.from(context).notify(ID_CONFIRM, notification)
    }

    fun clear(context: Context) {
        NotificationManagerCompat.from(context).cancel(ID_AVAILABLE)
        NotificationManagerCompat.from(context).cancel(ID_CONFIRM)
    }
}
