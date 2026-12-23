package net.rinowa.app.update

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import net.rinowa.app.notifications.ActiveConversation

/** 更新が進まなかった理由。画面にはこの種類だけを出す（通信の中身や例外の文面は残さない）。 */
class UpdateFailure(val code: String) : Exception(code)

/**
 * アプリ自身の更新。案内を見る → APK を取る → 確かめる → PackageInstaller で入れる。
 *
 * 安全の置き所は3つ。(1) Android が、同じ署名でない更新を断る。(2) [UpdateApkVerifier] が、渡す前に署名・版・ハッシュを確かめる。
 * (3) 案内は https の決まったホストだけ、版は手元より大きいものだけ（[UpdateManifest]・[UpdatePolicy]）。
 * この機能は、Google Play で配るビルドには入れない（Play の規約が、Play 以外からの自己更新を禁じている）。
 */
class AppUpdater(private val context: Context, private val store: UpdateStore = UpdateStore(context)) {

    sealed interface CheckResult {
        data object UpToDate : CheckResult

        data class Available(val manifest: UpdateManifest) : CheckResult
    }

    private val currentVersionCode: Int
        get() = net.rinowa.app.BuildConfig.VERSION_CODE

    /** 最新の版の案内を取る。通信できなければ [UpdateFailure]。 */
    suspend fun check(): CheckResult =
        withContext(Dispatchers.IO) {
            val connection = open(CHECK_URL)
            try {
                val status = connection.responseCode
                if (status == HttpURLConnection.HTTP_NO_CONTENT) {
                    store.markChecked(System.currentTimeMillis())
                    store.setAvailable(null)
                    return@withContext CheckResult.UpToDate
                }
                if (status != HttpURLConnection.HTTP_OK) throw UpdateFailure("server_$status")
                val body = readBounded(connection.inputStream, MAX_MANIFEST_BYTES).toString(Charsets.UTF_8)
                val manifest = UpdateManifest.parse(body) ?: throw UpdateFailure("manifest_invalid")
                store.markChecked(System.currentTimeMillis())
                if (UpdatePolicy.isNewer(manifest, currentVersionCode)) {
                    store.setAvailable(body)
                    CheckResult.Available(manifest)
                } else {
                    store.setAvailable(null)
                    CheckResult.UpToDate
                }
            } catch (failure: UpdateFailure) {
                throw failure
            } catch (failure: java.io.IOException) {
                throw UpdateFailure("network")
            } finally {
                connection.disconnect()
            }
        }

    /** 上限までしか読まない。終わりの無い応答でメモリをあふれさせない。上限を超えたら [UpdateFailure]。 */
    private fun readBounded(input: java.io.InputStream, limit: Int): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        input.use {
            val buffer = ByteArray(2048)
            while (true) {
                val read = it.read(buffer)
                if (read < 0) break
                if (out.size() + read > limit) throw UpdateFailure("manifest_too_large")
                out.write(buffer, 0, read)
            }
        }
        return out.toByteArray()
    }

    /** すでに取り終えて、確かめも済んだ APK。無ければ null。 */
    fun downloaded(manifest: UpdateManifest): File? =
        apkFile(manifest).takeIf { it.isFile && UpdateApkVerifier.matchesManifest(it, manifest) }

    /**
     * APK を取り、案内と照らし、Android に読ませて確かめる。確かめに通らないものは消す。
     * 失敗は [UpdateFailure]。
     */
    suspend fun download(manifest: UpdateManifest, onProgress: (Long) -> Unit = {}): File =
        withContext(Dispatchers.IO) {
            val directory = updatesDirectory().apply { mkdirs() }
            // 古い版の取りかけ・取り終えたものは、ここで片付ける。
            directory.listFiles()?.filter { it.name != apkFile(manifest).name }?.forEach { it.delete() }
            val target = apkFile(manifest)
            val part = File(directory, target.name + ".part")
            part.delete()
            val connection = open(manifest.url)
            try {
                if (connection.responseCode != HttpURLConnection.HTTP_OK) {
                    throw UpdateFailure("server_${connection.responseCode}")
                }
                var total = 0L
                connection.inputStream.use { input ->
                    part.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            total += read
                            // 案内より大きく来たら、そこで止める（終わりの無い応答で保存先をあふれさせない）。
                            if (total > manifest.size) throw UpdateFailure("size_mismatch")
                            output.write(buffer, 0, read)
                            onProgress(total)
                        }
                    }
                }
            } catch (failure: UpdateFailure) {
                part.delete()
                throw failure
            } catch (failure: java.io.IOException) {
                part.delete()
                throw UpdateFailure("network")
            } finally {
                connection.disconnect()
            }
            if (!UpdateApkVerifier.matchesManifest(part, manifest)) {
                part.delete()
                throw UpdateFailure("hash_mismatch")
            }
            check(part.renameTo(target)) { "rename_failed" }
            UpdateApkVerifier.verifyForInstall(context, target, manifest).onFailure {
                target.delete()
                throw UpdateFailure("bad_apk")
            }
            target
        }

    /** 他のアプリの APK を入れる許可（「提供元不明のアプリ」）が、このアプリに出ているか。 */
    fun canInstall(): Boolean = context.packageManager.canRequestPackageInstalls()

    /**
     * 確かめ済みの APK を、PackageInstaller に渡す。結果は [UpdateInstallReceiver] に届く。
     * Android 12 以降で、このアプリが前回の入れ手の記録（installer of record）になっていれば、確認の画面なしで入る。
     * 渡す直前にも前面かを見る。押したあとにほかのアプリへ移った人へ、割り込まないため（[UpdatePolicy.mayInstall]）。
     */
    suspend fun install(file: File) {
        withContext(Dispatchers.IO) {
            val installer = context.packageManager.packageInstaller
            val params =
                PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                    setAppPackageName(context.packageName)
                    setSize(file.length())
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                    }
                    // Android 14 から、更新の持ち主を、このアプリにできる。ほかの入れ手が勝手に更新するには、確認が要る。
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                        setRequestUpdateOwnership(true)
                    }
                }
            val id = installer.createSession(params)
            try {
                installer.openSession(id).use { session ->
                    file.inputStream().use { input ->
                        session.openWrite("rinowa.apk", 0, file.length()).use { output ->
                            input.copyTo(output)
                            session.fsync(output)
                        }
                    }
                    val result =
                        PendingIntent.getBroadcast(
                            context,
                            id,
                            Intent(context, UpdateInstallReceiver::class.java).setAction(UpdateInstallReceiver.ACTION),
                            // 結果の情報は、インストーラが後から書き足す。変更できる形でなければ渡せない。
                            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
                        )
                    if (!ActiveConversation.isForeground()) throw UpdateFailure("left_app")
                    session.commit(result.intentSender)
                }
            } catch (failure: Exception) {
                // swallow-ok: 作りかけの入れ込みを捨てるだけ。失敗しても、ここでできることは無く、元の失敗を伝える。
                runCatching { installer.abandonSession(id) }
                throw failure as? UpdateFailure ?: UpdateFailure("install_denied")
            }
        }
    }

    /** 取り終えたファイルを片付ける（入れ終わったあと・やめたとき）。 */
    fun cleanup() {
        updatesDirectory().listFiles()?.forEach { it.delete() }
    }

    private fun updatesDirectory() = File(context.noBackupFilesDir, "updates")

    private fun apkFile(manifest: UpdateManifest) = File(updatesDirectory(), "rinowa-${manifest.versionCode}.apk")

    private fun open(url: String): HttpURLConnection {
        require(url.startsWith("https://${UpdateManifest.HOST}/")) { "foreign_host" }
        return (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 30_000
            // 別の場所へ向ける応答には従わない。決まったホストの決まった窓口だけと話す。
            instanceFollowRedirects = false
            setRequestProperty("User-Agent", "Rinowa/${net.rinowa.app.BuildConfig.VERSION_NAME}")
            setRequestProperty("Accept", "application/json, application/octet-stream")
        }
    }

    companion object {
        const val CHECK_URL = "https://${UpdateManifest.HOST}/api/android-update.php"
        private const val MAX_MANIFEST_BYTES = 8 * 1024
    }
}
