package blog.nextlab.echo.auth

import com.google.firebase.auth.FirebaseUser
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import org.json.JSONObject

object AccountMailClient {
    data class LoginOptions(val apple: Boolean = false, val line: Boolean = false)

    suspend fun options(): LoginOptions =
        withContext(Dispatchers.IO) {
            runCatching {
                    val connection =
                        URL("https://echo.nextlab.blog/rinowa-config.php").openConnection()
                            as HttpURLConnection
                    try {
                        connection.connectTimeout = 8000
                        connection.readTimeout = 8000
                        check(connection.responseCode == 200)
                        val json =
                            JSONObject(
                                connection.inputStream.bufferedReader().use { it.readText() }
                            )
                        LoginOptions(json.optBoolean("appleLogin"), json.optBoolean("lineLogin"))
                    } finally {
                        connection.disconnect()
                    }
                }
                .onFailure {
                    blog.nextlab.echo.crypto.CryptoProblems.record("account/login-options", it)
                }
                .getOrDefault(LoginOptions())
        }

    suspend fun send(user: FirebaseUser, kind: String, resend: Boolean = false) =
        withContext(Dispatchers.IO) {
            if (kind == "verify" && resend) {
                user.sendEmailVerification().await()
                return@withContext
            }
            try {
                sendFromService(user, kind)
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException || kind != "verify")
                    throw error
                user.sendEmailVerification().await()
            }
        }

    private suspend fun sendFromService(user: FirebaseUser, kind: String) {
        val token = user.getIdToken(false).await().token ?: error("ログインし直してください")
        val connection =
            URL("https://echo.nextlab.blog/account-mail.php").openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 10000
            connection.readTimeout = 20000
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setRequestProperty("Authorization", "Bearer $token")
            connection.setRequestProperty("Content-Type", "application/json")
            connection.outputStream.use {
                it.write(JSONObject().put("kind", kind).toString().toByteArray(Charsets.UTF_8))
            }
            check(connection.responseCode in 200..299) {
                if (connection.responseCode == 429) "少し待ってから確認メールを送り直してください"
                else "メールを送信できませんでした。もう一度お試しください。"
            }
            val reply = JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
            if (reply.optBoolean("pending"))
                error("メールの送信が遅れています。自動で再試行します。しばらく待っても届かない場合は送り直してください。")
        } finally {
            connection.disconnect()
        }
    }
}
