package blog.nextlab.echo.data

import android.os.Process
import android.os.SystemClock
import android.util.Log

/**
 * 起動してから各出来事が起きるまでの時間（プロセスの開始からのミリ秒）。起動直後の遅さの原因を探すための計測。
 * 手元で adb から明示的に有効にしたときだけ出る。人・会話・メッセージ・本文は含めない。
 */
internal object StartupClock {
    private const val TAG = "RinowaTiming"

    /** 処理にかかった時間（ミリ秒）と、プロセス開始からの終了時刻を出す。 */
    suspend fun <T> span(name: String, action: suspend () -> T): T {
        if (!Log.isLoggable(TAG, Log.DEBUG)) return action()
        val started = SystemClock.elapsedRealtime()
        try {
            return action()
        } finally {
            val now = SystemClock.elapsedRealtime()
            Log.println(Log.DEBUG, TAG, "SPAN $name ms=${now - started} end=${now - Process.getStartElapsedRealtime()}")
        }
    }

    fun mark(name: String) {
        if (!Log.isLoggable(TAG, Log.DEBUG)) return
        // println は縮小しても残るよう、わざと使っている。
        Log.println(
            Log.DEBUG,
            TAG,
            "STARTUP $name t=${SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime()}",
        )
    }
}
