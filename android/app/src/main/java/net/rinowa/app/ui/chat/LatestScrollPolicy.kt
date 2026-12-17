package net.rinowa.app.ui.chat

/** 届いたメッセージで下に付いていくかどうかを変えるのは、人のドラッグ・フリックだけ。 */
internal class LatestScrollPolicy {
    var following = true
        private set

    var userScrolling = false
        private set

    fun onScroll(dragging: Boolean, scrolling: Boolean, nearLatest: Boolean): Boolean {
        if (dragging) userScrolling = true
        if (userScrolling) following = nearLatest
        if (!dragging && !scrolling) userScrolling = false
        return following
    }

    fun follow() {
        following = true
    }

    /** 検索の結果など、狙った行へ飛ぶ前に追従をやめる。 */
    fun release() {
        following = false
    }
}
