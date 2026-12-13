package blog.nextlab.echo

import blog.nextlab.echo.core.model.*
import blog.nextlab.echo.data.*
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class CachedChatPresentationTest {
    private val me = UserId("cache-owner")

    private fun message(
        id: String,
        at: Long,
        content: MessageContent = MessageContent.Text(MessageText("Fixture $id")),
    ) = Message(MessageId(id), UserId("cache-peer"), content, at, false, "Peer")

    private fun conversation(preview: String = MessageRepository.LOCKED_PREVIEW) =
        Conversation(
            ConversationId("cache-room"),
            "Peer",
            MessageText(preview),
            300,
            4,
            false,
            0,
            true,
        )

    @Test
    fun olderReadablePreviewSurvivesNewEncryptedArrivalAndPreservesSender() {
        val entry =
            MessageCache.Entry("cache-room", "old", "cache-peer", 100, "text", "Cached fixture")
        val result = cachedConversationPreview(conversation(), entry, me)
        assertEquals("Cached fixture", result.preview.value)
        assertFalse(result.previewIsOutgoing)
        assertEquals(300L, result.lastTimestampMs)
        assertEquals(4, result.unreadCount)
        assertEquals(
            "New fixture",
            cachedConversationPreview(conversation("New fixture"), entry, me).preview.value,
        )
        assertEquals(
            MessageRepository.LOCKED_PREVIEW,
            cachedConversationPreview(conversation(), null, me).preview.value,
        )
    }

    @Test
    fun partialOfflineSnapshotKeepsCachedHistoryButConfirmedDeletionWins() {
        val cached = listOf(message("old", 1), message("latest", 2))
        val retracted = message("latest", 2, MessageContent.Retracted)
        assertEquals(
            listOf(cached[0], retracted),
            mergeCachedThread(cached, listOf(retracted), true),
        )
        assertEquals(cached, mergeCachedThread(cached, emptyList(), true))
        assertEquals(listOf(retracted), mergeCachedThread(cached, listOf(retracted), false))
        assertEquals(emptyList<Message>(), mergeCachedThread(cached, emptyList(), false))
    }

    @Test
    fun coldHistoryPublishesOneReadableBatchWithoutLockedRows() = runBlocking {
        val rows = (1..40).map { message("$it", it.toLong(), MessageContent.Locked("fixture")) }
        val screens = mutableListOf<List<Message>>()
        openHistoryBatch(
            rows,
            100,
            { it.copy(content = MessageContent.Text(MessageText("Opened fixture"))) },
            { screens.add(it) },
        )
        assertEquals(1, screens.size)
        assertEquals(40, screens.single().size)
        assertTrue(screens.single().all { it.content !is MessageContent.Locked })
    }

    @Test
    fun 不正な内容は再復号せず正常な本文と一緒に返す() = runBlocking {
        val invalid =
            message(
                "invalid",
                1,
                MessageContent.Locked("synthetic", MessageOpenFailure.InvalidPayload),
            )
        val readable = message("readable", 2)
        var opened = 0
        val screens = mutableListOf<List<Message>>()
        val rows =
            openHistoryBatch(
                listOf(invalid, readable),
                100,
                {
                    opened++
                    it
                },
                { screens.add(it) },
            )
        assertEquals(0, opened)
        assertEquals(listOf(invalid, readable), rows)
        assertEquals(rows, screens.single())
    }

    @Test
    fun liveArrivalAppearsBeforeOldUnavailableHistoryAndCanRecoverLater() = runBlocking {
        val rows =
            listOf(
                message("old", 1, MessageContent.Locked("old-fixture")),
                message("new", 101, MessageContent.Locked("new-fixture")),
            )
        val screens = mutableListOf<List<Message>>()
        val unresolved =
            openHistoryBatch(
                rows,
                100,
                {
                    if (it.id.value == "new")
                        it.copy(content = MessageContent.Text(MessageText("New fixture")))
                    else it
                },
                { screens.add(it) },
            )
        assertEquals(listOf("new"), screens.first().map { it.id.value })
        assertTrue(screens.all { list -> list.none { it.content is MessageContent.Locked } })
        assertTrue(unresolved.first().content is MessageContent.Locked)
        val recovered =
            openHistoryBatch(
                unresolved,
                100,
                { it.copy(content = MessageContent.Text(MessageText("Recovered fixture"))) },
                { screens.add(it) },
            )
        assertEquals(2, recovered.size)
        assertEquals(listOf("old", "new"), screens.last().map { it.id.value })
    }
}
