package blog.nextlab.echo

import blog.nextlab.echo.core.model.*
import blog.nextlab.echo.data.CloudPayloadCodec
import blog.nextlab.echo.data.MessageEnvelope
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CloudPayloadCodecTest {
    private val fixtures
        get() = JSONArray(researchFixture("wire/cloud-fixtures.json").readText())

    @Test
    fun frozenReferenceVectorsMatchAndMixedHistoryOpens() {
        val fixtures = fixtures
        repeat(fixtures.length()) { index ->
            val fixture = fixtures.getJSONObject(index)
            val json = fixture.getJSONObject("content").toString()
            val content = MessageEnvelope.open(json)!!
            val reply = MessageEnvelope.openReply(json)
            val encoded =
                CloudPayloadCodec.sealForSend(
                    content,
                    reply,
                    fixture.getString("id"),
                    fixture.getString("sender"),
                    fixture.getLong("timestamp"),
                    true,
                )
            assertEquals(
                fixture.getString("name"),
                fixture.getString("frame"),
                JSONObject(encoded).getString("d"),
            )
            assertEquals(content, MessageEnvelope.open(encoded))
            assertEquals(reply, MessageEnvelope.openReply(encoded))
            assertEquals(
                content,
                MessageEnvelope.open(
                    CloudPayloadCodec.normalise(encoded, fixture.getString("sender"))!!
                ),
            )
            assertNull(CloudPayloadCodec.normalise(encoded, "another-sender"))
            assertNull(MessageEnvelope.decode(encoded, "another-sender"))
            assertEquals(
                content,
                MessageEnvelope.decode(encoded, fixture.getString("sender"))?.content,
            )
            assertEquals(reply, MessageEnvelope.decode(encoded, fixture.getString("sender"))?.reply)
            assertEquals(
                MessageEnvelope.seal(content, reply),
                CloudPayloadCodec.sealForSend(
                    content,
                    reply,
                    fixture.getString("id"),
                    fixture.getString("sender"),
                    fixture.getLong("timestamp"),
                ),
            )
        }
        assertEquals(
            MessageContent.Text(MessageText("Legacy fixture")),
            MessageEnvelope.open("Legacy fixture"),
        )
    }

    @Test
    fun unsupportedContentAndNonCanonicalIdsKeepJson() {
        val call = MessageContent.Call(false, CallOutcome.Completed, 5)
        val text = MessageContent.Text(MessageText("Fixture"))
        assertEquals(
            MessageEnvelope.seal(call),
            CloudPayloadCodec.sealForSend(
                call,
                null,
                "ABCDEFGHIJKLMNOPQRST",
                "ABCDEFGHIJKLMNOPQRSTUVWXYZab",
                10,
                true,
            ),
        )
        assertEquals(
            MessageEnvelope.seal(text),
            CloudPayloadCodec.sealForSend(text, null, "legacy-id", "legacy-uid", 10, true),
        )
        val reply = ReplyPreview(MessageId("legacy"), "Fixture", MessageText("Text"))
        assertEquals(
            MessageEnvelope.seal(text, reply),
            CloudPayloadCodec.sealForSend(
                text,
                reply,
                "ABCDEFGHIJKLMNOPQRST",
                "ABCDEFGHIJKLMNOPQRSTUVWXYZab",
                10,
                true,
            ),
        )
    }

    @Test
    fun truncatedOversizedAndInvalidExperimentalFramesNeverBecomeText() {
        val frame = fixtures.getJSONObject(0).getString("frame")
        val examples = listOf("", "@@@", frame.dropLast(4), "A".repeat(90_000))
        for (data in examples) {
            val value = JSONObject().put("t", "yosegi-v1").put("d", data).toString()
            assertNull(CloudPayloadCodec.normalise(value))
            assertNull(MessageEnvelope.open(value))
        }
    }
}
