package net.rinowa.app

import net.rinowa.app.update.UpdateApkVerifier
import net.rinowa.app.update.UpdateConditions
import net.rinowa.app.update.UpdateManifest
import net.rinowa.app.update.UpdatePolicy
import net.rinowa.app.update.UpdatePreferences
import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** アプリ内更新の、通信も OS も使わない部分: 案内の読み取りと、いつ進めてよいかの方針。 */
class UpdateLogicTest {
    private val hash = "ab".repeat(32)

    private fun manifestJson(
        code: Int = 150,
        name: String = "0.24.1",
        sha: String = hash,
        size: Long = 28_000_000,
        url: String = "https://rinowa.net/download/download.php?f=rinowa-0.24.1-release.apk",
        notes: String = "更新内容",
    ) =
        JSONObject()
            .put("versionCode", code)
            .put("versionName", name)
            .put("sha256", sha)
            .put("size", size)
            .put("url", url)
            .put("notes", notes)
            .toString()

    @Test
    fun aWellFormedManifestIsRead() {
        val manifest = UpdateManifest.parse(manifestJson())
        assertNotNull(manifest)
        assertEquals(150, manifest!!.versionCode)
        assertEquals("0.24.1", manifest.versionName)
    }

    @Test
    fun malformedOrHostileManifestsAreRefused() {
        val cases =
            listOf(
                "not json",
                "{}",
                manifestJson(code = 0),
                manifestJson(name = "latest"),
                manifestJson(sha = "AB".repeat(32)),
                manifestJson(sha = "ab".repeat(31)),
                manifestJson(size = 0),
                manifestJson(size = UpdateManifest.MAX_APK_BYTES + 1),
                manifestJson(notes = "x".repeat(501)),
                // 別のホスト・http・別の窓口・別の版のファイル名・余計な追記は、どれも読まない。
                manifestJson(url = "https://evil.example/download/download.php?f=rinowa-0.24.1-release.apk"),
                manifestJson(url = "http://rinowa.net/download/download.php?f=rinowa-0.24.1-release.apk"),
                manifestJson(url = "https://rinowa.net/download/other.php?f=rinowa-0.24.1-release.apk"),
                manifestJson(url = "https://rinowa.net/download/download.php?f=rinowa-0.24.2-release.apk"),
                manifestJson(url = "https://rinowa.net/download/download.php?f=rinowa-0.24.1-release.apk&x=1"),
                manifestJson(url = "https://rinowa.net.evil.example/download/download.php?f=rinowa-0.24.1-release.apk"),
                manifestJson(url = "https://rinowa.net/../download.php?f=rinowa-0.24.1-release.apk"),
            )
        cases.forEachIndexed { index, text -> assertNull("case $index", UpdateManifest.parse(text)) }
    }

    private fun conditions(
        current: Int = 149,
        unmetered: Boolean = true,
        batteryLow: Boolean = false,
        foreground: Boolean = false,
        call: Boolean = false,
    ) = UpdateConditions(current, unmetered, batteryLow, foreground, call)

    private val manifest = UpdateManifest.parse(manifestJson())!!

    @Test
    fun onlyANewerVersionIsAccepted() {
        assertTrue(UpdatePolicy.isNewer(manifest, 149))
        assertFalse("同じ版は入れ直さない", UpdatePolicy.isNewer(manifest, 150))
        assertFalse("古い版へは戻さない", UpdatePolicy.isNewer(manifest, 151))
        val on = UpdatePreferences()
        assertFalse(UpdatePolicy.mayDownload(manifest, on, conditions(current = 150)))
        assertFalse(UpdatePolicy.mayInstall(manifest, conditions(current = 151, foreground = true)))
    }

    @Test
    fun downloadingFollowsThePreferencesAndTheNetwork() {
        val on = UpdatePreferences(automatic = true, unmeteredOnly = true)
        assertTrue(UpdatePolicy.mayDownload(manifest, on, conditions()))
        assertFalse("モバイルデータでは取らない", UpdatePolicy.mayDownload(manifest, on, conditions(unmetered = false)))
        assertTrue(
            "Wi-Fi のみを切れば、モバイルデータでも取る",
            UpdatePolicy.mayDownload(manifest, UpdatePreferences(true, false), conditions(unmetered = false)),
        )
        assertFalse("自動を切れば裏では取らない", UpdatePolicy.mayDownload(manifest, UpdatePreferences(false, true), conditions()))
        assertFalse("電池が少ないときは取らない", UpdatePolicy.mayDownload(manifest, on, conditions(batteryLow = true)))
    }

    @Test
    fun installingNeverInterruptsACallOrTheUser() {
        assertTrue("Rinowa を開いて押したときは入れる", UpdatePolicy.mayInstall(manifest, conditions(foreground = true)))
        assertFalse("ほかのアプリを使っている間は入れない", UpdatePolicy.mayInstall(manifest, conditions(foreground = false)))
        assertFalse("通話中は、押されても入れない", UpdatePolicy.mayInstall(manifest, conditions(foreground = true, call = true)))
    }

    /** 裏の仕事が入れ始めると、Play プロテクトの案内がほかのアプリの上に出る。 */
    @Test
    fun theBackgroundWorkerNeverInstalls() {
        val source = File("src/main/java/net/rinowa/app/update/UpdateWorker.kt").readText()
        assertFalse(Regex("""\.install\(""").containsMatchIn(source))
        val updater = File("src/main/java/net/rinowa/app/update/AppUpdater.kt").readText()
        assertTrue(
            "渡す直前に、前面かを見る",
            Regex("""if \(!ActiveConversation\.isForeground\(\)\) throw [^\n]+\n\s+session\.commit\(""")
                .containsMatchIn(updater.replace("\r\n", "\n")),
        )
    }

    @Test
    fun fileHashAndSizeMustMatchTheManifest() {
        val file = File.createTempFile("update-test", ".apk")
        try {
            file.writeBytes(ByteArray(1000) { (it % 251).toByte() })
            val actual = UpdateApkVerifier.sha256(file)
            assertEquals(64, actual.length)
            val good = UpdateManifest.parse(manifestJson(sha = actual, size = 1000))!!
            assertTrue(UpdateApkVerifier.matchesManifest(file, good))
            assertFalse("大きさが違う", UpdateApkVerifier.matchesManifest(file, UpdateManifest.parse(manifestJson(sha = actual, size = 999))!!))
            assertFalse("中身が違う", UpdateApkVerifier.matchesManifest(file, UpdateManifest.parse(manifestJson(sha = hash, size = 1000))!!))
            file.writeBytes(ByteArray(1000) { 7 })
            assertFalse("書き換えられたら合わない", UpdateApkVerifier.matchesManifest(file, good))
        } finally {
            file.delete()
        }
    }

    @Test
    fun signersMustBeNonEmptyAndIdentical() {
        val own = setOf("aa", "bb")
        assertTrue(UpdateApkVerifier.sameSigners(own, setOf("bb", "aa")))
        assertFalse(UpdateApkVerifier.sameSigners(own, setOf("aa")))
        assertFalse(UpdateApkVerifier.sameSigners(own, setOf("aa", "bb", "cc")))
        assertFalse("署名が読めないものは通さない", UpdateApkVerifier.sameSigners(emptySet(), emptySet()))
        assertFalse(UpdateApkVerifier.sameSigners(own, emptySet()))
    }
}
