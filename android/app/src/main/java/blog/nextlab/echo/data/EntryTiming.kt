package blog.nextlab.echo.data

import android.os.SystemClock
import android.util.Log

/** 手元で明示的に有効にしたときだけの時間計測。人・会話・メッセージ・ファイル名・中身は含めない。 */
internal object EntryTiming {
    private const val TAG = "RinowaTiming"

    enum class Stage {
        TAP,
        HOT_THREAD_HIT,
        HOT_THREAD_MISS,
        VIEW_MODEL,
        COMPOSE,
        BODY_DRAW,
        AVATAR_DRAW,
        DISK_THREAD,
        PROFILE_CACHE,
        AVATAR_DECODE,
        CACHE_ROWS,
        LOCAL_SNAPSHOT_ROWS,
        REMOTE_SNAPSHOT_ROWS,
        LOCKED_ROWS,
        READY_EMIT,
        VIEW_DATA,
        CACHE_WRITE_ROWS,
        CACHE_WRITE_FAIL,

        // 送信の内訳。どこで時間がかかるかを見る（本文は含めない）。
        SEND_ENCRYPT,
        SEND_WRITE,
        PREP_TRACK,
        PREP_CLAIM,
        PREP_SHARE,
    }

    class Attempt internal constructor(private val started: Long) {
        private val seen = java.util.EnumSet.noneOf(Stage::class.java)

        @Synchronized
        fun mark(stage: Stage) {
            if (seen.add(stage)) output(stage, SystemClock.elapsedRealtime() - started)
        }
    }

    @Volatile private var active: Attempt? = null

    fun begin() {
        active =
            if (Log.isLoggable(TAG, Log.DEBUG))
                Attempt(SystemClock.elapsedRealtime()).also { it.mark(Stage.TAP) }
            else null
    }

    fun current(): Attempt? = active

    fun count(stage: Stage, count: Int) {
        if (Log.isLoggable(TAG, Log.DEBUG))
            Log.println(Log.DEBUG, TAG, "${stage.name} count=$count")
    }

    suspend fun <T> measure(stage: Stage, action: suspend () -> T): T {
        if (!Log.isLoggable(TAG, Log.DEBUG)) return action()
        val started = SystemClock.elapsedRealtime()
        try {
            return action()
        } finally {
            output(stage, SystemClock.elapsedRealtime() - started)
        }
    }

    private fun output(stage: Stage, elapsed: Long) {
        // println は縮小しても残るよう、わざと使っている。adb で有効にしない限り出ない。
        Log.println(Log.DEBUG, TAG, "${stage.name} ms=$elapsed")
    }
}
