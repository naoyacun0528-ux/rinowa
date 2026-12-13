package blog.nextlab.echo

import android.content.Context
import android.content.Intent
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import blog.nextlab.echo.direct.*
import java.io.File
import kotlinx.coroutines.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** 2台目の端末・明示的な引数・作り物のデータが要る。普段の CI では走らない。 */
class DirectDeviceTest {
    @Test
    fun syntheticPeerReceipts() = runBlocking {
        val args = InstrumentationRegistry.getArguments()
        org.junit.Assume.assumeTrue(args.getString("directRun") != null)
        val run = args.getString("directRun")!!
        require(run.matches(Regex("[a-z0-9-]{4,40}")))
        val role = args.getString("directRole") ?: "responder"
        val context = ApplicationProvider.getApplicationContext<Context>()
        val transport: DirectTransport =
            if (args.getString("directTier") == "lan") LanDirectTransport(context)
            else NearbyDirectTransport(context)
        val preference =
            if (args.getString("directMode") == "low") DirectPreference.OfflineCapable
            else DirectPreference.Fastest
        val report =
            JSONObject()
                .put("tier", transport.capabilities.tier.name)
                .put("mode", preference.name)
                .put("role", role)
        val activity =
            ActivityScenario.launch<android.app.Activity>(
                Intent().setClassName(context, "blog.nextlab.echo.LabFixtureActivity")
            )
        val probe = DirectProbe(transport)
        val receipts = org.json.JSONArray()
        val began = System.nanoTime()
        val receive =
            launch(Dispatchers.Default) { transport.receive().collect { probe.receive(it) } }
        val found = CompletableDeferred<DiscoveredPeer>()
        val discovery =
            launch(Dispatchers.Default) {
                transport.discoverPeers("$run-$role", preference).collect {
                    if (it.advertisedLabel.contains(run) && !it.advertisedLabel.endsWith(role))
                        found.complete(it)
                }
            }
        try {
            if (role == "initiator") {
                val peer = withTimeout(45_000) { found.await() }
                report.put("discoveryMs", (System.nanoTime() - began) / 1_000_000)
                var failure: Throwable? = null
                val link =
                    withTimeout(15_000) { transport.connect(peer) }
                        .getOrElse {
                            failure = it
                            null
                        }
                assertNotNull("connection ${failure?.javaClass?.simpleName}", link)
                report.put("connectionMs", (System.nanoTime() - began) / 1_000_000)
                val target = transport.trustForTesting(link!!)
                for (size in listOf(64, 1024, 16_384)) repeat(5) {
                    val result = probe.measure(target, size)
                    receipts.put(
                        JSONObject().put("bytes", result.bytes).put("rttMs", result.roundTripMs)
                    )
                }
                report.put("successes", receipts.length()).put("receipts", receipts)
                File(context.filesDir, "direct-result.json").writeText(report.toString())
                assertEquals(15, receipts.length())
            } else {
                withTimeout(60_000) { while (probe.requests.get() < 15) delay(20) }
                delay(500)
                report.put("completed", true).put("receiptsReturned", probe.requests.get())
                File(context.filesDir, "direct-result.json").writeText(report.toString())
            }
        } finally {
            discovery.cancel()
            receive.cancelAndJoin()
            transport.shutdown()
            activity.close()
        }
    }
}
