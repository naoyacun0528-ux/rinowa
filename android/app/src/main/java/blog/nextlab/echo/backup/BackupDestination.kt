package blog.nextlab.echo.backup

import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import kotlinx.coroutines.tasks.await

/** 本人だけが読めるアカウントの情報だけ。トークンやバックアップの秘密は端末に残す。 */
class BackupDestination(private val db: FirebaseFirestore) {
    data class Account(val email: String, val accountId: String)

    private fun reference(owner: String) =
        db.collection("users").document(owner).collection("settings").document("backup")

    suspend fun get(owner: String): Account? {
        val row = reference(owner).get().await()
        if (!row.exists()) return null
        check(row.getString("provider") == "google-drive") { "バックアップ先の設定を確認できません" }
        return Account(row.getString("email").orEmpty(), row.getString("accountId").orEmpty())
            .also { check(it.email.isNotBlank() && it.accountId.isNotBlank()) { "保存先の情報を確認できません" } }
    }

    suspend fun remember(owner: String, account: Account) {
        db.runTransaction { transaction ->
                val row = transaction.get(reference(owner))
                check(!row.exists() || row.getString("accountId") == account.accountId) {
                    "設定済みの保存先と異なるGoogleアカウントです。同じアカウントを選んでください。"
                }
                if (!row.exists() || row.getString("email") != account.email)
                    transaction.set(
                        reference(owner),
                        mapOf(
                            "provider" to "google-drive",
                            "email" to account.email,
                            "accountId" to account.accountId,
                            "updatedAt" to FieldValue.serverTimestamp(),
                        ),
                    )
            }
            .await()
    }
}
