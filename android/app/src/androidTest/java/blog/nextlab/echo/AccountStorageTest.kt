package blog.nextlab.echo

import android.content.Context
import android.content.ContextWrapper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import blog.nextlab.echo.backup.BackupArchive
import blog.nextlab.echo.backup.RestoredMessages
import blog.nextlab.echo.core.model.*
import blog.nextlab.echo.data.AccountRetirement
import blog.nextlab.echo.data.MessageEnvelope
import blog.nextlab.echo.data.ThreadCache
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AccountStorageTest {
    @Test
    fun unownedLegacyHistoryIsPreservedWithoutBeingAssignedToAnAccount() {
        val base = ApplicationProvider.getApplicationContext<Context>()
        val directory = File(base.cacheDir, "history-isolation-${UUID.randomUUID()}")
        check(directory.mkdirs())
        val context =
            object : ContextWrapper(base) {
                override fun getFilesDir(): File = directory
            }
        val owner = UserId("legacy-${UUID.randomUUID()}")
        val other = UserId("other-${UUID.randomUUID()}")
        val room = ConversationId("synthetic-room")
        val id = MessageId("synthetic-message")
        val content = MessageContent.Text(MessageText("synthetic legacy"))
        val legacy = File(directory, "restored-history.json")
        try {
            legacy.writeText(JSONObject().put(id.value, MessageEnvelope.seal(content)).toString())
            val restored = RestoredMessages(context)
            assertNull(restored.contentFor(owner, room, id))
            assertNull(restored.contentFor(other, room, id))
            assertTrue(legacy.isFile)
            restored.merge(
                BackupArchive.Parsed(
                    1,
                    owner,
                    42,
                    listOf(BackupArchive.Entry(room, id, owner, 41, content)),
                )
            )
            assertNotNull(RestoredMessages(context).contentFor(owner, room, id))
            assertNull(RestoredMessages(context).contentFor(other, room, id))
            restored.erase(owner)
            assertFalse(legacy.exists())
            assertNull(RestoredMessages(context).contentFor(owner, room, id))
        } finally {
            directory.deleteRecursively()
        }
    }

    @Test
    fun retiringOneAccountBlocksConcurrentWritesAndPreservesAnother() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val owner = UserId("retired-${UUID.randomUUID()}")
        val other = UserId("kept-${UUID.randomUUID()}")
        val room = ConversationId("synthetic-room")
        val id = MessageId("synthetic-message")
        val cache = ThreadCache(context)
        val restored = RestoredMessages(context)
        val retirement = AccountRetirement(context)
        fun row(user: UserId) =
            Message(id, user, MessageContent.Text(MessageText("synthetic")), 42, true, "test")
        fun archive(user: UserId) =
            BackupArchive.Parsed(
                1,
                user,
                42,
                listOf(
                    BackupArchive.Entry(
                        room,
                        id,
                        user,
                        41,
                        MessageContent.Text(MessageText("synthetic")),
                    )
                ),
            )
        try {
            cache.put(owner, room, listOf(row(owner)))
            cache.put(other, room, listOf(row(other)))
            restored.merge(archive(owner))
            restored.merge(archive(other))
            assertNotNull(restored.contentFor(owner, room, id))
            assertNotNull(restored.contentFor(other, room, id))
            val secondRoom = ConversationId("second-room")
            restored.merge(
                BackupArchive.Parsed(
                    1,
                    other,
                    43,
                    listOf(
                        BackupArchive.Entry(
                            secondRoom,
                            id,
                            other,
                            42,
                            MessageContent.Text(MessageText("second-content")),
                        )
                    ),
                )
            )
            assertEquals(
                "synthetic",
                (restored.contentFor(other, room, id) as MessageContent.Text).body.value,
            )
            assertEquals(
                "second-content",
                (restored.contentFor(other, secondRoom, id) as MessageContent.Text).body.value,
            )
            val writers = Executors.newFixedThreadPool(2)
            repeat(50) {
                writers.submit {
                    cache.schedule(owner, room, listOf(row(owner)))
                    cache.markViewed(owner, room, listOf(id))
                }
            }
            retirement.retire(owner)
            cache.erase(owner)
            restored.erase(owner)
            writers.shutdown()
            assertTrue(writers.awaitTermination(5, TimeUnit.SECONDS))
            cache.put(owner, room, listOf(row(owner)))
            assertTrue(cache.load(owner, room).isEmpty())
            assertFalse(cache.wasViewed(owner, room, id))
            assertEquals(1, cache.load(other, room).size)
            assertNull(RestoredMessages(context).contentFor(owner, room, id))
            assertNotNull(RestoredMessages(context).contentFor(other, room, id))
            try {
                restored.merge(archive(owner))
                fail("deleted account restored again")
            } catch (_: IllegalStateException) {}
        } finally {
            retirement.retire(owner)
            retirement.retire(other)
            cache.erase(owner)
            cache.erase(other)
            restored.erase(owner)
            restored.erase(other)
            retirement.completed(owner)
            retirement.completed(other)
        }
    }
}
