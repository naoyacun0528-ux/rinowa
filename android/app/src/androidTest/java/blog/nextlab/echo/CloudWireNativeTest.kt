package blog.nextlab.echo

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import blog.nextlab.echo.data.*
import java.io.File
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.matrix.rustcomponents.sdk.crypto.*

/** 互換性の試験。使い捨ての作り物の SDK 保管庫と、書き出した試験用の鍵を使う。 */
class CloudWireNativeTest {
    @Test
    fun webAndNativeMegolmCarryBothPayloadFormats() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val folder = context.getExternalFilesDir(null)!!
        val inputFile = File(folder, "web-packets.json")
        org.junit.Assume.assumeTrue(inputFile.exists())
        val packet = JSONObject(inputFile.readText())
        val fixtures = JSONArray(File(folder, "cloud-fixtures.json").readText())
        val path = File(context.cacheDir, "wire-fixture-${UUID.randomUUID()}").apply { mkdirs() }
        val sender = packet.getString("sender")
        val password = "synthetic-export-password"
        try {
            OlmMachine("@$sender:lowan.local", "LABNATIVE", path.absolutePath, null).use { machine
                ->
                machine.importRoomKeys(
                    packet.getString("keys"),
                    password,
                    object : ProgressListener {
                        override fun onProgress(progress: Int, total: Int) = Unit
                    },
                )
                val incoming = packet.getJSONArray("rows")
                repeat(incoming.length()) { index ->
                    val row = incoming.getJSONObject(index)
                    val event =
                        JSONObject()
                            .put("type", "m.room.encrypted")
                            .put("sender", "@$sender:lowan.local")
                            .put("event_id", "\$fixture-$index")
                            .put("origin_server_ts", 1791400000000L)
                            .put("content", JSONObject(row.getString("cipher")))
                            .toString()
                    val result =
                        machine.decryptRoomEvent(
                            event,
                            packet.getString("room"),
                            false,
                            false,
                            uniffi.matrix_sdk_crypto.DecryptionSettings(
                                uniffi.matrix_sdk_crypto.TrustRequirement.UNTRUSTED
                            ),
                        )
                    val body =
                        JSONObject(result.clearEvent).getJSONObject("content").getString("body")
                    assertEquals(
                        MessageEnvelope.open(row.getJSONObject("content").toString()),
                        MessageEnvelope.open(CloudPayloadCodec.normalise(body, sender)!!),
                    )
                    assertEquals(
                        MessageEnvelope.openReply(row.getJSONObject("content").toString()),
                        MessageEnvelope.openReply(body),
                    )
                }
                val room = "!synthetic-native-wire:lowan.local"
                machine.shareRoomKey(
                    room,
                    emptyList(),
                    EncryptionSettings(
                        EventEncryptionAlgorithm.MEGOLM_V1_AES_SHA2,
                        604800000uL,
                        100uL,
                        HistoryVisibility.JOINED,
                        false,
                        false,
                    ),
                )
                val rows = JSONArray()
                repeat(fixtures.length()) { index ->
                    val fixture = fixtures.getJSONObject(index)
                    val content =
                        MessageEnvelope.open(fixture.getJSONObject("content").toString())!!
                    val reply =
                        MessageEnvelope.openReply(fixture.getJSONObject("content").toString())
                    for (experiment in listOf(false, true)) {
                        val body =
                            CloudPayloadCodec.sealForSend(
                                content,
                                reply,
                                fixture.getString("id"),
                                sender,
                                fixture.getLong("timestamp"),
                                experiment,
                            )
                        val cipher =
                            machine.encrypt(
                                room,
                                "m.room.message",
                                JSONObject().put("body", body).toString(),
                            )
                        rows.put(
                            JSONObject()
                                .put("name", fixture.getString("name"))
                                .put("format", if (experiment) "yosegi" else "json")
                                .put("content", fixture.getJSONObject("content"))
                                .put("cipher", cipher)
                                .put("plainBytes", body.toByteArray().size)
                                .put("cipherBytes", cipher.toByteArray().size)
                        )
                    }
                }
                File(folder, "native-packets.json")
                    .writeText(
                        JSONObject()
                            .put("sender", sender)
                            .put("room", room)
                            .put("keys", machine.exportRoomKeys(password, 100000))
                            .put("rows", rows)
                            .toString()
                    )
            }
        } finally {
            assertTrue(path.deleteRecursively())
        }
    }
}
