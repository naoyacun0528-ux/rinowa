package net.rinowa.app.update

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import kotlinx.coroutines.flow.MutableSharedFlow
import net.rinowa.app.notifications.ActiveConversation

/**
 * PackageInstaller の結果を受ける。公開しない（自分の PendingIntent からだけ呼ばれる）。
 *
 * 入れ終わると、このアプリのプロセスは Android に終わらされる。ここで残せるのは、確認が要るときの案内と、失敗の理由だけ。
 */
class UpdateInstallReceiver : BroadcastReceiver() {
    @Suppress("DEPRECATION")
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION) return
        val store = UpdateStore(context)
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirmation =
                    (if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU)
                        intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                    else intent.getParcelableExtra(Intent.EXTRA_INTENT)) ?: return
                if (ActiveConversation.isForeground()) {
                    // 使っている最中に押した更新。そのまま確認の画面を出す。
                    context.startActivity(confirmation.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } else {
                    UpdateNotifier.confirm(context, confirmation)
                }
            }
            PackageInstaller.STATUS_SUCCESS -> {
                store.setFailure(null)
                AppUpdater(context, store).cleanup()
                UpdateNotifier.clear(context)
            }
            else -> {
                // 理由の文面は端末や版で変わり、パスなどが入ることがある。覚えるのは「失敗した」という印だけ。
                store.setFailure("install_failed")
                failed.tryEmit("install_failed")
            }
        }
    }

    companion object {
        const val ACTION = "net.rinowa.app.UPDATE_INSTALL_RESULT"

        /** 入らなかった・やめた。更新の画面が「入れています…」から戻るために聞く（入ったときはアプリごと終わる）。 */
        val failed = MutableSharedFlow<String>(extraBufferCapacity = 1)
    }
}
