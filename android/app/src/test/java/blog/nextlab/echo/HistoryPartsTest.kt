package blog.nextlab.echo

import blog.nextlab.echo.crypto.HistoryParts
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class HistoryPartsTest {
    private fun part(index: Int, text: String, total: Int = 2, id: String = "transfer") =
        JSONObject()
            .put("request", "request")
            .put("transfer", id)
            .put("total", total)
            .put("index", index)
            .put("password", "a".repeat(64))
            .put("part", text)

    @Test
    fun reorderedAndIdenticalDuplicatesAreAcceptedOnce() {
        val parts = HistoryParts()
        assertNull(parts.accept(part(1, "b"), "request"))
        assertNull(parts.accept(part(1, "b"), "request"))
        assertEquals("ab", parts.accept(part(0, "a"), "request")?.first)
    }

    @Test
    fun conflictingDuplicateDiscardsTheWholeTransfer() {
        val parts = HistoryParts()
        parts.accept(part(0, "a"), "request")
        assertNull(parts.accept(part(0, "different"), "request"))
        assertNull(parts.accept(part(1, "b"), "request"))
    }

    @Test
    fun malformedOrUnrelatedPartsCannotCompleteATransfer() {
        val parts = HistoryParts()
        for (invalid in
            listOf(
                part(0, "a", 257),
                part(-1, "a"),
                part(2, "a"),
                part(0, "a", id = ""),
                part(0, "x".repeat(35001)),
                part(0, "a").put("index", 0.5),
            )) {
            assertNull(parts.accept(invalid, "request"))
        }
        assertNull(parts.accept(part(0, "a"), "another-request"))
        assertNull(parts.accept(part(1, "b"), "request"))
    }

    @Test
    fun interruptedAndEvictedTransfersCannotReuseOldParts() {
        val parts = HistoryParts()
        for (id in listOf("old", "two", "three", "four")) parts.accept(
            part(0, "a", id = id),
            "request",
        )
        assertNull(parts.accept(part(1, "b", id = "old"), "request"))
        parts.clear()
        assertNull(parts.accept(part(1, "b", id = "four"), "request"))
    }
}
