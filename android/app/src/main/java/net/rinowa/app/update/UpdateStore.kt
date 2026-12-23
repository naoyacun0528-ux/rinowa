package net.rinowa.app.update

import android.content.Context
import android.content.SharedPreferences

/**
 * 更新についての、この端末の記録。利用者の設定と、最後に見つけた版。
 *
 * アカウントには結び付けない（端末のアプリの話で、誰がログインしているかと関係が無い）。OS のバックアップには含めない。
 */
class UpdateStore(context: Context) {
    // rename-ok: 更新機能で新しく作った記録で、旧名が存在しない。
    private val prefs = context.applicationContext.getSharedPreferences("rinowa.update", Context.MODE_PRIVATE)

    fun preferences(): UpdatePreferences =
        UpdatePreferences(
            automatic = prefs.getBoolean(KEY_AUTOMATIC, true),
            unmeteredOnly = prefs.getBoolean(KEY_UNMETERED_ONLY, true),
        )

    fun setAutomatic(value: Boolean) = prefs.edit().putBoolean(KEY_AUTOMATIC, value).apply()

    fun setUnmeteredOnly(value: Boolean) = prefs.edit().putBoolean(KEY_UNMETERED_ONLY, value).apply()

    /** 最後に確かめた時刻（ミリ秒）。無ければ 0。 */
    fun lastCheckedAt(): Long = prefs.getLong(KEY_CHECKED_AT, 0L)

    fun markChecked(at: Long) = prefs.edit().putLong(KEY_CHECKED_AT, at).apply()

    /** 見つけた新しい版。無ければ null。読めなければ無いものとして扱う。 */
    fun available(): UpdateManifest? = prefs.getString(KEY_AVAILABLE, null)?.let(UpdateManifest::parse)

    /** 案内の原文を覚える（読み直すときに同じ検査を通すため）。null で消す。 */
    fun setAvailable(rawManifest: String?) {
        val edit = prefs.edit()
        if (rawManifest == null) edit.remove(KEY_AVAILABLE) else edit.putString(KEY_AVAILABLE, rawManifest)
        edit.apply()
    }

    /** 見つけた版が変わるたびに呼ぶ。返した関数で止める。 */
    fun onAvailableChanged(changed: () -> Unit): () -> Unit {
        val listener =
            SharedPreferences.OnSharedPreferenceChangeListener { _, key -> if (key == KEY_AVAILABLE) changed() }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        return { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }

    /** 同じ版のことを何度も通知しないための記録。 */
    fun notifiedVersion(): Int = prefs.getInt(KEY_NOTIFIED, 0)

    fun markNotified(versionCode: Int) = prefs.edit().putInt(KEY_NOTIFIED, versionCode).apply()

    /** 最後の失敗の理由（コードだけ）。画面に出す。 */
    fun lastFailure(): String? = prefs.getString(KEY_FAILURE, null)

    fun setFailure(code: String?) {
        val edit = prefs.edit()
        if (code == null) edit.remove(KEY_FAILURE) else edit.putString(KEY_FAILURE, code)
        edit.apply()
    }

    private companion object {
        const val KEY_AUTOMATIC = "automatic"
        const val KEY_UNMETERED_ONLY = "unmeteredOnly"
        const val KEY_CHECKED_AT = "checkedAt"
        const val KEY_AVAILABLE = "available"
        const val KEY_NOTIFIED = "notified"
        const val KEY_FAILURE = "failure"
    }
}
