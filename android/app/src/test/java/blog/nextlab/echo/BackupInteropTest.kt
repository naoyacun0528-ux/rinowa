package blog.nextlab.echo

import blog.nextlab.echo.backup.BackupCipher
import java.io.File
import java.nio.ByteBuffer
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BackupInteropTest {
    @Test
    fun frozenWebAndroidAndLegacyArchivesRemainReadable() {
        val vectors = JSONArray(researchFixture("backup/interoperability.json").readText())
        for (index in 0 until vectors.length()) {
            val vector = vectors.getJSONObject(index)
            val bytes = Base64.getDecoder().decode(vector.getString("sealed"))
            val password = vector.getString("password").toCharArray()
            assertArrayEquals(
                vector.getString("plain").toByteArray(),
                BackupCipher.open(bytes, password),
            )
            assertNull(BackupCipher.open(bytes, "Incorrect123!".toCharArray()))
            bytes[bytes.lastIndex] = (bytes.last().toInt() xor 1).toByte()
            assertNull(BackupCipher.open(bytes, password))
        }
    }

    @Test
    fun productionAndroidWriterProducesTheCanonicalHeader() {
        val plain = "書庫の相互確認・synthetic"
        val password = "Synthetic123!"
        val sealed = BackupCipher.seal(plain.toByteArray(), password.toCharArray())
        assertEquals(40 + 16 + plain.toByteArray().size, sealed.size)
        File("build/backup-interop-android.json")
            .writeText(
                JSONObject()
                    .put("plain", plain)
                    .put("password", password)
                    .put("sealed", Base64.getEncoder().encodeToString(sealed))
                    .toString()
            )
        val expensive = sealed.copyOf()
        ByteBuffer.wrap(expensive).putInt(8, 10_000_001)
        assertNull(BackupCipher.open(expensive, password.toCharArray()))
        assertNull(BackupCipher.open(sealed.copyOf(55), password.toCharArray()))
    }
}
