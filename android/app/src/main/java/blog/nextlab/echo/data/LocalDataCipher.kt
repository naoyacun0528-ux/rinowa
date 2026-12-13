package blog.nextlab.echo.data

import android.content.Context
import android.util.Base64
import com.google.crypto.tink.Aead
import com.google.crypto.tink.KeyTemplates
import com.google.crypto.tink.aead.AeadConfig
import com.google.crypto.tink.integration.android.AndroidKeysetManager

/** 端末内の本文・添付鍵をTinkで包む。鍵セットはAndroid Keystoreで保護する。 */
internal class LocalDataCipher(context: Context) {
    private val app = context.applicationContext
    private val aead: Aead by lazy {
        AeadConfig.register()
        AndroidKeysetManager.Builder()
            .withSharedPref(app, "keyset", "rinowa_local_data_keys")
            .withKeyTemplate(KeyTemplates.get("AES256_GCM"))
            .withMasterKeyUri("android-keystore://rinowa_local_data_master")
            .build()
            .keysetHandle
            .getPrimitive(Aead::class.java)
    }

    fun seal(value: String, scope: String): String =
        PREFIX +
            Base64.encodeToString(
                aead.encrypt(value.toByteArray(Charsets.UTF_8), scope.toByteArray(Charsets.UTF_8)),
                Base64.NO_WRAP,
            )

    fun open(value: String, scope: String): String {
        if (!value.startsWith(PREFIX)) return value // 旧版は読んだ後の書き込みで移行する。
        return String(
            aead.decrypt(
                Base64.decode(value.removePrefix(PREFIX), Base64.NO_WRAP),
                scope.toByteArray(Charsets.UTF_8),
            ),
            Charsets.UTF_8,
        )
    }

    companion object {
        const val PREFIX = "RNLC1:"
    }
}
