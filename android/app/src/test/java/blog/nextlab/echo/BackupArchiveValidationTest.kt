package blog.nextlab.echo

import blog.nextlab.echo.backup.BackupArchive
import blog.nextlab.echo.core.model.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BackupArchiveValidationTest {
    private fun good() =
        JSONObject(
            BackupArchive.write(
                UserId("owner"),
                42,
                listOf(
                    BackupArchive.Entry(
                        ConversationId("room"),
                        MessageId("m1"),
                        UserId("sender"),
                        41,
                        MessageContent.Text(MessageText("synthetic")),
                    )
                ),
            )
        )

    @Test
    fun oneInvalidEntryRejectsEntireArchive() {
        val invalid =
            listOf<Any>(
                JSONObject.NULL,
                7,
                "invalid",
                JSONObject(),
                JSONObject()
                    .put("c", "room")
                    .put("m", "bad")
                    .put("s", "sender")
                    .put("t", 41)
                    .put("e", JSONObject()),
            )
        invalid.forEach { bad ->
            val root = good()
            root.getJSONArray("messages").put(bad)
            assertNull(BackupArchive.read(root.toString()))
        }
    }

    @Test
    fun missingOrMistypedMandatoryFieldsAreRejected() {
        for (key in listOf("v", "owner", "at", "messages")) {
            val root = good()
            root.remove(key)
            assertNull(BackupArchive.read(root.toString()))
        }
        for (key in listOf("c", "m", "s", "t", "e")) {
            val root = good()
            root.getJSONArray("messages").getJSONObject(0).remove(key)
            assertNull(BackupArchive.read(root.toString()))
        }
        for (key in listOf("c", "m", "s", "t", "e")) {
            val root = good()
            root.getJSONArray("messages").getJSONObject(0).put(key, true)
            assertNull(BackupArchive.read(root.toString()))
        }
    }

    @Test
    fun duplicateIdentifiersAndInvalidTimestampsAreRejected() {
        val root = good()
        root.getJSONArray("messages").put(root.getJSONArray("messages").getJSONObject(0))
        assertNull(BackupArchive.read(root.toString()))
        for (bad in listOf<Any>(-1, 1.5, "41", JSONObject.NULL)) {
            val changed = good()
            changed.getJSONArray("messages").getJSONObject(0).put("t", bad)
            assertNull(BackupArchive.read(changed.toString()))
        }
    }

    @Test
    fun explicitEmptyArchiveAndLegacyRoomKeyAbsenceAreValid() {
        val empty = JSONObject(BackupArchive.write(UserId("owner"), 0, emptyList()))
        assertNotNull(BackupArchive.read(empty.toString()))
        assertEquals(1, BackupArchive.read(good().toString())!!.entries.size)
    }
}
