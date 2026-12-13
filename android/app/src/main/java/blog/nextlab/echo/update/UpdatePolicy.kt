package blog.nextlab.echo.update

/** 更新について、利用者が決めていること（設定画面）。 */
data class UpdatePreferences(
    /** 新しい版を見つけたら、自動で取得して入れる。切れば、案内だけ出す。 */
    val automatic: Boolean = true,
    /** 取得は Wi-Fi など従量制でない回線のときだけ。 */
    val unmeteredOnly: Boolean = true,
)

/** いまの端末の状態。判断に要るものだけ。 */
data class UpdateConditions(
    val currentVersionCode: Int,
    val unmetered: Boolean,
    val batteryLow: Boolean,
    val appInForeground: Boolean,
    val callActive: Boolean,
)

/**
 * 更新を、いつ・どこまで進めてよいかの判断。通信も Android の API も使わず、試験できる形にしてある。
 */
object UpdatePolicy {

    /** 手元より新しい版か。同じか古い版へは戻さない（古い署名つきの APK を差し出されても受けない）。 */
    fun isNewer(manifest: UpdateManifest, currentVersionCode: Int): Boolean =
        manifest.versionCode > currentVersionCode

    /** 裏で APK を取りに行ってよいか。 */
    fun mayDownload(manifest: UpdateManifest, preferences: UpdatePreferences, now: UpdateConditions): Boolean =
        isNewer(manifest, now.currentVersionCode) &&
            preferences.automatic &&
            !now.batteryLow &&
            (!preferences.unmeteredOnly || now.unmetered)

    /**
     * 取得済みの APK を、いま入れてよいか。
     *
     * 入れるとアプリのプロセスが終わる。使っている最中・通話中に切らない。確認なしで入る（Android 12 以降で条件が合うとき）のは
     * 背面にあるときだけなので、前面にあるときは、利用者が選んだとき（[userRequested]）に限る。
     */
    fun mayInstall(
        manifest: UpdateManifest,
        preferences: UpdatePreferences,
        now: UpdateConditions,
        userRequested: Boolean,
    ): Boolean {
        if (!isNewer(manifest, now.currentVersionCode)) return false
        if (now.callActive) return false
        if (userRequested) return true
        return preferences.automatic && !now.appInForeground
    }
}
