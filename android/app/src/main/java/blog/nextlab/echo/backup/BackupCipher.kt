package blog.nextlab.echo.backup

import java.nio.ByteBuffer
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * LOWANBK v1。PBKDF2-SHA256（60万回）とAES-256-GCMを使う。 ヘッダ40バイト（識別子8、反復回数4、salt16、nonce12）も認証対象にする。
 * 過去の書庫を読めるよう識別子は維持し、旧Web版のnonce16も読み取り時だけ受け付ける。 新規保存のパスワード規則はBackupPasswordが担当する。旧6桁の書庫は引き続き復元できる。
 * パスワードを忘れた場合の復元手段はない。
 */
object BackupCipher {

    /** [secret] から導いた鍵で封をする。空の secret で呼んではいけない。 */
    fun seal(plaintext: ByteArray, secret: CharArray): ByteArray {
        require(secret.isNotEmpty()) { "バックアップパスワードが空です" }

        val random = SecureRandom()
        val salt = ByteArray(SALT_BYTES).also(random::nextBytes)
        val nonce = ByteArray(NONCE_BYTES).also(random::nextBytes)
        val header = header(ITERATIONS, salt, nonce)

        val key = derive(secret, salt, ITERATIONS)
        return try {
            val cipher =
                Cipher.getInstance(TRANSFORMATION).apply {
                    init(
                        Cipher.ENCRYPT_MODE,
                        SecretKeySpec(key, "AES"),
                        GCMParameterSpec(TAG_BITS, nonce),
                    )
                    updateAAD(header)
                }
            val sealed = cipher.doFinal(plaintext)
            ByteBuffer.allocate(header.size + sealed.size).put(header).put(sealed).array()
        } finally {
            key.fill(0)
        }
    }

    /**
     * バックアップを開く。開かなければ null。
     *
     * null は「この secret ではこのファイルは開かない」で、暗証番号違い・途中で切れた ダウンロード・改竄のどれでも同じ答えになる。意図的にそうしている。違いを教えるのは、
     * ファイルを持つ者に*どの推測が近かったか*を教えること。
     */
    fun open(blob: ByteArray, secret: CharArray): ByteArray? {
        if (secret.isEmpty()) return null
        if (blob.size < HEADER_BYTES + TAG_BITS / 8) return null

        val buffer = ByteBuffer.wrap(blob)
        val magic = ByteArray(MAGIC.size).also(buffer::get)
        if (!magic.contentEquals(MAGIC)) return null

        val iterations = buffer.int
        // ばかげて小さいコストを名乗るファイルは、誰かが編集したファイル。下の認証でも
        // 捕まるが、ここで拒否すればそもそも計算しない。
        if (iterations !in MIN_ITERATIONS..MAX_ITERATIONS) return null

        val salt = ByteArray(SALT_BYTES).also(buffer::get)
        val key = derive(secret, salt, iterations)
        return try {
            // 旧Web版だけがnonceを16バイトにしていた。認証を保ったまま読み取りを救済する。
            listOf(HEADER_BYTES, HEADER_BYTES + 4).firstNotNullOfOrNull { size ->
                if (blob.size < size + TAG_BITS / 8) return@firstNotNullOfOrNull null
                // swallow-ok: パスワード違い・改竄・異なる旧形式は同じ認証失敗として返す。
                runCatching {
                    val cipher =
                        Cipher.getInstance(TRANSFORMATION).apply {
                            init(
                                Cipher.DECRYPT_MODE,
                                SecretKeySpec(key, "AES"),
                                GCMParameterSpec(TAG_BITS, blob.copyOfRange(28, size)),
                            )
                            updateAAD(blob.copyOfRange(0, size))
                        }
                    cipher.doFinal(blob.copyOfRange(size, blob.size))
                }
                    // swallow-ok: パスワード違い・改竄・異なる旧形式は同じ認証失敗として返す。
                    .getOrNull()
            }
        } finally {
            key.fill(0)
        }
    }

    private fun header(iterations: Int, salt: ByteArray, nonce: ByteArray): ByteArray =
        ByteBuffer.allocate(HEADER_BYTES).put(MAGIC).putInt(iterations).put(salt).put(nonce).array()

    private fun derive(secret: CharArray, salt: ByteArray, iterations: Int): ByteArray {
        val spec = PBEKeySpec(secret, salt, iterations, KEY_BITS)
        return try {
            SecretKeyFactory.getInstance(KDF).generateSecret(spec).encoded
        } finally {
            // 中間の配列は文字の複製を持つ。呼び出し側の配列は呼び出し側のもので、
            // 画面から読んだ人が消す。
            spec.clearPassword()
        }
    }

    /**
     * PBKDF2-HMAC-SHA256。
     *
     * 2026年時点で最強ではない（Argon2id がある）が、**プラットフォームに入っている 中では**最強。これのためにネイティブのパスワードハッシュを持ち込むと、署名し、
     * 配り、更新し続けるライブラリが1つ増える。docs/PRIVACY_PRINCIPLES.md が禁じて いるのは暗号を発明することで、公開されたものから選ぶことではない。
     *
     * API 26 以上が要る。それより古い端末では、黙って SHA-1 に落ちるのではなく バックアップの画面がそう言う。黙った代替は誰も気付かない。
     */
    private const val KDF = "PBKDF2withHmacSHA256"
    const val MIN_API = 26

    /** 中位機で約1秒。当てずっぽうではなく実測（テストを参照）。 */
    const val ITERATIONS = 600_000

    private const val MIN_ITERATIONS = 100_000
    private const val MAX_ITERATIONS = 10_000_000

    private val MAGIC =
        byteArrayOf(
            'L'.code.toByte(),
            'O'.code.toByte(),
            'W'.code.toByte(),
            'A'.code.toByte(),
            'N'.code.toByte(),
            'B'.code.toByte(),
            'K'.code.toByte(),
            1,
        )

    private const val SALT_BYTES = 16
    private const val NONCE_BYTES = 12
    private const val KEY_BITS = 256
    private const val TAG_BITS = 128
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val HEADER_BYTES = 8 + 4 + SALT_BYTES + NONCE_BYTES
}
