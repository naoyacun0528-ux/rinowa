package blog.nextlab.echo

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.crypto.DeviceFingerprint
import blog.nextlab.echo.crypto.KnownDevices
import blog.nextlab.echo.data.AccountRetirement
import java.util.UUID
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class KnownDevicesStorageTest {
    @Test
    fun deviceChangesStayWithinTheOwnerAndRetirementStopsWrites() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val owner = UserId("synthetic-${UUID.randomUUID()}")
        val other = UserId("synthetic-${UUID.randomUUID()}")
        val peer = UserId("synthetic-peer")
        val store = KnownDevices(context, owner)
        val device = DeviceFingerprint("DEVICE", "synthetic-ed25519", false, false, 1)
        val retirement = AccountRetirement(context)
        try {
            assertNull(store.compare(peer, listOf(device)))
            store.remember(peer, listOf(device))
            assertTrue(store.compare(peer, listOf(device))!!.isEmpty())
            assertNull(KnownDevices(context, other).compare(peer, listOf(device)))
            assertEquals(listOf("DEVICE"), store.compare(peer, emptyList())!!.removedIds)
            assertEquals(
                1,
                store.compare(peer, listOf(device.copy(ed25519 = "changed")))!!.changed.size,
            )
            retirement.retire(owner)
            store.remember(peer, listOf(device.copy(ed25519 = "changed")))
            retirement.cancel(owner)
            assertTrue(store.compare(peer, listOf(device))!!.isEmpty())
        } finally {
            retirement.cancel(owner)
            context
                .getSharedPreferences("rinowa_known_devices", Context.MODE_PRIVATE)
                .edit()
                .remove("${owner.value}:${peer.value}")
                .commit()
        }
    }
}
