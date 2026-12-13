package blog.nextlab.echo

import blog.nextlab.echo.direct.*
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class DirectRouteExperimentTest {
    private fun envelope() =
        DirectRouteExperiment.Envelope(
            "fixture-room",
            "fixture-id",
            """{"algorithm":"m.megolm.v1.aes-sha2","ciphertext":"synthetic-cipher","session_id":"synthetic-session","sender_key":"synthetic-key"}""",
        )

    private val peer = PeerLink("fixture-peer", DirectTier.Nearby)

    @Test
    fun defaultDenyKeepsCloudAndNeverSendsToLabTrustedPeer() = runBlocking {
        var commits = 0
        var sends = 0
        val done = CompletableDeferred<DirectRouteExperiment.Outcome>()
        DirectRouteExperiment(
                this,
                { commits++ },
                { _, _ ->
                    sends++
                    true
                },
                outcome = { done.complete(it) },
            )
            .commit(envelope(), peer)
            .getOrThrow()
        assertEquals(DirectRouteExperiment.Outcome.Rejected, done.await())
        assertEquals(1, commits)
        assertEquals(0, sends)
    }

    @Test
    fun slowDirectDoesNotDelayCloudConfirmationAndHasBoundedTimeout() = runBlocking {
        val done = CompletableDeferred<DirectRouteExperiment.Outcome>()
        val never = CompletableDeferred<Unit>()
        val router =
            DirectRouteExperiment(
                this,
                {},
                { _, _ ->
                    never.await()
                    true
                },
                { _, _ -> true },
                { done.complete(it) },
                800,
            )
        withTimeout(500) { router.commit(envelope(), peer).getOrThrow() }
        assertEquals(DirectRouteExperiment.Outcome.TimedOut, done.await())
    }

    @Test
    fun directReceiptDoesNotTurnFailedCloudWriteIntoSavedHistory() = runBlocking {
        val done = CompletableDeferred<DirectRouteExperiment.Outcome>()
        val router =
            DirectRouteExperiment(
                this,
                { throw java.io.IOException("synthetic-offline") },
                { _, _ -> true },
                { _, _ -> true },
                { done.complete(it) },
            )
        assertTrue(router.commit(envelope(), peer).isFailure)
        assertEquals(DirectRouteExperiment.Outcome.Received, done.await())
    }

    @Test
    fun plaintextIsRejectedAndDuplicateEffectsAreScopedAndRetired() {
        try {
            DirectRouteExperiment.Envelope("room", "id", """{"t":"text","b":"synthetic"}""")
            fail()
        } catch (_: IllegalArgumentException) {}
        val arrivals = DirectArrivalWindow("fixture-owner", 2)
        assertTrue(arrivals.firstArrival("fixture-owner", "room", "id"))
        assertFalse(arrivals.firstArrival("fixture-owner", "room", "id"))
        assertFalse(arrivals.firstArrival("other-owner", "room", "id"))
        assertTrue(arrivals.firstArrival("fixture-owner", "other-room", "id"))
        arrivals.retire()
        assertFalse(arrivals.firstArrival("fixture-owner", "room", "next"))
    }
}
