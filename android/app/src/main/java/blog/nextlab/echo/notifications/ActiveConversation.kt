package blog.nextlab.echo.notifications

/**
 * いま画面に出ている会話。無ければ null。
 *
 * すでに読んでいる会話への通知は雑音。届くのを本人が見ている。しかも、目を向けて いる当のものについて、手の中の端末を震わせることになる。
 *
 * push サーバーにはこれを知りようが無い。知るには、受信者全員がどの画面を見ているかを 継続的に伝える必要があり、通知1つを省くために集めてよい情報ではない。だから判断は
 * ここ、答えを無料で持っている端末の側でやる。
 *
 * 表示先はルートのナビゲーション、前面状態は Activity が書く。遷移中の古い画面は触らない。
 */
object ActiveConversation {

    private data class Destination(val owner: Any, val id: String?)

    @Volatile private var destination: Destination? = null
    @Volatile private var foreground = false

    /** 現在選ばれている表示先。 */
    @Synchronized
    fun select(owner: Any, id: String?): Boolean {
        val changed = destination?.owner !== owner || destination?.id != id
        destination = Destination(owner, id)
        return changed
    }

    @Synchronized
    fun release(owner: Any) {
        if (destination?.owner === owner) destination = null
    }

    /** 表示先を保持して前面状態だけ切り替える。復帰後にも同じ会話を認識する。 */
    @Synchronized
    fun setForeground(value: Boolean) {
        foreground = value
    }

    fun currentOpen(): String? = destination?.id.takeIf { foreground }

    /** アプリが前面にあるか。アプリ内更新が、使っている最中に入れ始めないために見る。 */
    fun isForeground(): Boolean = foreground

    fun isOpen(conversationId: String): Boolean = foreground && destination?.id == conversationId

    /** 通知を出すことと画面の移動を順番に行う。会話を開いたあとに、古い問い合わせが通知を出さないように。 */
    @Synchronized
    fun postUnlessOpen(id: String, post: () -> Unit) {
        if (!isOpen(id)) post()
    }
}
