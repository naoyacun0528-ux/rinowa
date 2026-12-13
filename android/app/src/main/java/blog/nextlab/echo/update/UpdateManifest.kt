package blog.nextlab.echo.update

import org.json.JSONObject

/**
 * サーバーが案内する、最新の Android 版。
 *
 * サーバーの `android-update.php` が返す。ここで読むのは「どの版か」「どこにあるか」「どんな中身のはずか」だけで、
 * 入れてよいかを決めるのはこの案内ではない。決めるのは Android（同じ署名の更新しか受け付けない）と、
 * [UpdateApkVerifier] が確かめる署名・版・ハッシュ。案内が書き換えられても、他人の APK は入らない。
 */
data class UpdateManifest(
    val versionCode: Int,
    val versionName: String,
    /** APK 全体の SHA-256（小文字16進、64桁）。 */
    val sha256: String,
    val size: Long,
    val url: String,
    val notes: String,
) {
    companion object {
        /** 配る場所。別のホストを指す案内は読まない。 */
        const val HOST = "echo.nextlab.blog"

        /** 大きすぎる案内や APK は、壊れているか悪意がある。 */
        const val MAX_APK_BYTES = 300L * 1024 * 1024
        private const val MAX_NOTES = 500

        private val NAME = Regex("""\d{1,3}\.\d{1,3}\.\d{1,3}""")
        private val HASH = Regex("""[0-9a-f]{64}""")

        // https://echo.nextlab.blog/<任意の1階層>/download.php?f=rinowa-<版>-release.apk
        private val URL =
            Regex("""https://${Regex.escape(HOST)}/[A-Za-z0-9_-]{1,64}/download\.php\?f=(rinowa-(\d{1,3}\.\d{1,3}\.\d{1,3})-release\.apk)""")

        /** 読めないもの・形が合わないものは null。 */
        fun parse(text: String): UpdateManifest? =
            runCatching {
                    val json = JSONObject(text)
                    val code = json.getInt("versionCode")
                    val name = json.getString("versionName")
                    val hash = json.getString("sha256")
                    val size = json.getLong("size")
                    val url = json.getString("url")
                    val notes = json.optString("notes", "")
                    val match = URL.matchEntire(url)
                    if (
                        code <= 0 ||
                            !NAME.matches(name) ||
                            !HASH.matches(hash) ||
                            size !in 1..MAX_APK_BYTES ||
                            match == null ||
                            // 版の名前が、ファイルの名前と食い違う案内は、取り違えか細工。
                            match.groupValues[2] != name ||
                            notes.length > MAX_NOTES
                    )
                        return@runCatching null
                    UpdateManifest(code, name, hash, size, url, notes)
                }
                // swallow-ok: 読めない案内は「更新なし」と同じに扱う。呼ぶ側が次の機会にもう一度確かめる。
                .getOrNull()
    }
}
