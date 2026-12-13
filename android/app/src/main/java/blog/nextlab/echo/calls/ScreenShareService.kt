package blog.nextlab.echo.calls

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import blog.nextlab.echo.R
import java.util.UUID

/** 許可は今の通話一つのもの。メモリにだけ置き、再起動のあとには使い回さない。 */
class ScreenShareService : Service() {
    private var owned: Request? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        val request = pending?.takeIf { it.id == intent?.getStringExtra("request") }
        if (request == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (owned === request) return START_NOT_STICKY
        owned = request
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, "画面共有", NotificationManager.IMPORTANCE_LOW)
        )
        val stop =
            PendingIntent.getService(
                this,
                0,
                Intent(this, ScreenShareService::class.java).setAction(STOP),
                PendingIntent.FLAG_IMMUTABLE,
            )
        val notification =
            NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("画面を共有しています")
                .setContentText("相手に選択した画面が表示されます")
                .setOngoing(true)
                .setSilent(true)
                .addAction(0, "共有を停止", stop)
                .build()
        runCatching {
            if (Build.VERSION.SDK_INT >= 29)
                startForeground(
                    0x0EC3,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION,
                )
            else startForeground(0x0EC3, notification)
            // WebRTC が getMediaProjection を呼ぶ前に、サービスの種類が有効になっている必要がある。
            request.ready(request.consent)
        }
            .onFailure {
                android.util.Log.w("Rinowa/calls", "screen sharing service refused", it)
                request.failed()
                stopSelf()
            }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        val request = owned
        owned = null
        if (pending === request) {
            pending = null
            request?.stopped?.invoke()
        }
        super.onDestroy()
    }

    private data class Request(
        val id: String,
        val consent: Intent,
        val ready: (Intent) -> Unit,
        val stopped: () -> Unit,
        val failed: () -> Unit,
    )

    companion object {
        private const val CHANNEL = "screen_share"
        private const val STOP = "blog.nextlab.echo.STOP_SCREEN_SHARE"
        private var pending: Request? = null

        fun start(
            context: Context,
            consent: Intent,
            ready: (Intent) -> Unit,
            stopped: () -> Unit,
            failed: () -> Unit,
        ) {
            check(pending == null)
            val request = Request(UUID.randomUUID().toString(), consent, ready, stopped, failed)
            pending = request
            runCatching {
                    context.startForegroundService(
                        Intent(context, ScreenShareService::class.java)
                            .putExtra("request", request.id)
                    )
                }
                .onFailure {
                    pending = null
                    android.util.Log.w("Rinowa/calls", "start screen sharing service failed", it)
                    failed()
                }
        }

        fun stop(context: Context) {
            // 遅れて届いた開始の指示で、古い許可を使わせない。
            pending = null
            context.stopService(Intent(context, ScreenShareService::class.java))
        }
    }
}
