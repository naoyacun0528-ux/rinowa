package net.rinowa.app

import net.rinowa.app.core.model.UserId
import net.rinowa.app.core.model.UserProfile
import net.rinowa.app.data.WarmProfiles
import org.junit.Assert.*
import org.junit.Test

class WarmProfilesTest {
    private val owner = UserId("fixture-owner")
    private val peer = UserId("fixture-peer")

    private fun profile(hash: String?) = UserProfile(peer, "Fixture", null, photoHash = hash)

    @Test
    fun openingAnotherScreenReusesMetadataAndConfirmedRemovalReplacesIt() {
        val cache = WarmProfiles()
        val ticket = cache.ticket(owner)
        cache.put(ticket, mapOf(peer to profile("a".repeat(64))))
        assertEquals("a".repeat(64), cache.get(owner, listOf(peer))[peer]?.photoHash)
        cache.put(ticket, mapOf(peer to profile(null)))
        assertNull(cache.get(owner, listOf(peer))[peer]?.photoHash)
        assertEquals(1, cache.get(owner, listOf(peer)).size)
    }

    @Test
    fun signOutAndAccountSwitchRejectLateRequestsIncludingSameAccountRelogin() {
        val cache = WarmProfiles()
        val old = cache.ticket(owner)
        cache.put(old, mapOf(peer to profile("a".repeat(64))))
        assertTrue(cache.get(UserId("other-fixture"), listOf(peer)).isEmpty())
        cache.forget(owner)
        val new = cache.ticket(owner)
        cache.put(old, mapOf(peer to profile("b".repeat(64))))
        assertTrue(cache.get(owner, listOf(peer)).isEmpty())
        cache.put(new, mapOf(peer to profile(null)))
        cache.ticket(UserId("other-fixture"))
        cache.put(new, mapOf(peer to profile("c".repeat(64))))
        assertTrue(cache.get(owner, listOf(peer)).isEmpty())
    }
}
