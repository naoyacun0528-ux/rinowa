package blog.nextlab.echo.calls

internal enum class IncomingCallPresentation {
    InApp,
    HeadsUp,
    FullScreen,
}

internal fun incomingCallPresentation(
    appInForeground: Boolean,
    interactive: Boolean,
    locked: Boolean,
): IncomingCallPresentation =
    when {
        !interactive || locked -> IncomingCallPresentation.FullScreen
        appInForeground -> IncomingCallPresentation.InApp
        else -> IncomingCallPresentation.HeadsUp
    }

/** MainActivity の可視状態。サービスの通知も画面遷移に合わせて更新する。 */
object IncomingCallVisibility {
    @Volatile
    var foreground: Boolean = false
        private set

    internal var onChanged: (() -> Unit)? = null

    fun setForeground(value: Boolean) {
        if (foreground == value) return
        foreground = value
        onChanged?.invoke()
    }
}
