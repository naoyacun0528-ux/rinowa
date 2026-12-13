package blog.nextlab.echo.crypto

/**
 * 暗号まわりの失敗の行き先。どこかへ行くようにするためのもの。
 *
 * 暗号層の呼び出しはどれも失敗しうるし、どれも例外を投げても意味が無い （鍵を取りに行っている最中の通信のつまずきで、会話の途中にアプリが落ちては困る）。 反射で書くと `runCatching
 * { }.getOrNull()` になり、結果として暗号化が静かに 止まって何も言わないアプリができる。「暗号エンジンを開けませんでした」がそれ以上
 * 何も出なかったのも、壊れた通話リスナーが「誰もかけてこない」と同じに見えたのも、それ。
 *
 * なので捕まえたうえで、**ここに記録する**。捕まえるのはよい。捕まえて忘れるのが問題。
 *
 * 1行のログではなく環状バッファなのは、手の中の端末では logcat が使えないから。 Direct Lab の検査画面から読めるので、ぶつかった本人が報告できる（机の上で再現
 * しなくてよい）。件数に上限があるのは、これが日誌ではなく診断だから。
 *
 * ここに入れてはいけないもの: **本文、平文、鍵**。この層が守っているのは、それらが 暗号化されずに端末を出ないこと。診断がそれを漏らせば台無しになる。書くのは
 * どの処理で起きたかと、例外のクラス名だけ。例外メッセージも残さない。
 */
object CryptoProblems {

    private val buffer = ProblemBuffer(20)

    /** 新しい順。 */
    val recent: List<String>
        get() = buffer.recent

    fun record(where: String, error: Throwable) {
        // SDK例外の本文にはアカウントや会話の識別子が入りうるので、型名だけを残す。
        val line = buffer.record(where, error)
        // logcat にも出す。ケーブルを繋いだ端末が机の上にある場合のために。
        android.util.Log.w("Rinowa/crypto", line)
    }

    fun clear() = buffer.clear()
}

/** 例外メッセージを受け付けない、内容を含まない診断の保存部分。 */
internal class ProblemBuffer(private val capacity: Int) {
    private val entries = ArrayDeque<String>()
    val recent: List<String>
        get() = synchronized(entries) { entries.toList() }

    fun record(where: String, error: Throwable): String =
        synchronized(entries) {
            val line = "$where: ${error::class.java.simpleName}"
            entries.addFirst(line)
            while (entries.size > capacity) entries.removeLast()
            line
        }

    fun clear() = synchronized(entries) { entries.clear() }
}
