package net.rinowa.app.update

/** 更新について、利用者が決めていること（設定画面）。 */
data class UpdatePreferences(
    /** 新しい版を見つけたら、裏で取っておく。入れるのは利用者が押したとき。切れば、案内だけ出す。 */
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
     * 取得済みの APK を、いま入れてよいか。利用者が「更新する」を押したあとにだけ聞く。
     *
     * 入れ始めると、Play プロテクトの案内が前に出ることがある。Google 側の画面で、出るかどうかは先に分からない。
     * 裏で入れると、ほかのアプリを使っている最中に割り込むので、Rinowa が前面にあるときに限る。通話中は切れるので入れない。
     */
    fun mayInstall(manifest: UpdateManifest, now: UpdateConditions): Boolean =
        isNewer(manifest, now.currentVersionCode) && !now.callActive && now.appInForeground
}
