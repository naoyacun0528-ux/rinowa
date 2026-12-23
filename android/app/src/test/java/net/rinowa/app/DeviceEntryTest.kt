package net.rinowa.app

import net.rinowa.app.core.model.UserId
import net.rinowa.app.crypto.DeviceTrustStore
import net.rinowa.app.ui.security.DeviceEntry
import net.rinowa.app.ui.security.deviceEntry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** ログイン直後、端末の確認より前にトーク一覧が出ていた不具合の再発防止。 */
class DeviceEntryTest {
    private val me = UserId("me")
    private val other = UserId("other")

    @Test
    fun aFreshLoginShowsNothingWhileTheServerIsAsked() {
        assertEquals(DeviceEntry.Checking, deviceEntry(me, null, null, rememberedTrust = false))
    }

    @Test
    fun aDeviceThatNeedsACodeGetsTheCodeScreen() {
        assertEquals(DeviceEntry.Verify, deviceEntry(me, me, null, rememberedTrust = false))
    }

    @Test
    fun theCodeScreenWinsOverAnOldRecord() {
        assertEquals(DeviceEntry.Verify, deviceEntry(me, me, me, rememberedTrust = true))
    }

    @Test
    fun aDeviceVerifiedBeforeEntersWithoutWaiting() {
        assertEquals(DeviceEntry.Enter, deviceEntry(me, null, null, rememberedTrust = true))
    }

    @Test
    fun aDeviceJustAdmittedEnters() {
        assertEquals(DeviceEntry.Enter, deviceEntry(me, null, me, rememberedTrust = false))
    }

    @Test
    fun anotherAccountsStateDoesNotOpenThisOne() {
        assertEquals(DeviceEntry.Checking, deviceEntry(me, null, other, rememberedTrust = false))
        assertEquals(DeviceEntry.Checking, deviceEntry(me, other, null, rememberedTrust = false))
    }

    @Test
    fun onlyThisAccountsTrustRecordCounts() {
        assertTrue(DeviceTrustStore.isTrustRecord(me, "me:DEVICE:curve", true))
        assertFalse(DeviceTrustStore.isTrustRecord(me, "me:DEVICE:curve", false))
        assertFalse(DeviceTrustStore.isTrustRecord(me, "me:secret:DEVICE:curve", "sealed"))
        assertFalse(DeviceTrustStore.isTrustRecord(me, "me:session", true))
        assertFalse(DeviceTrustStore.isTrustRecord(me, "me2:DEVICE:curve", true))
        assertFalse(DeviceTrustStore.isTrustRecord(me, "other:DEVICE:curve", true))
    }
}
