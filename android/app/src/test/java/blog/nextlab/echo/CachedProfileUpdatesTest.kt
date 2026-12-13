package blog.nextlab.echo

import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.core.model.UserProfile
import blog.nextlab.echo.data.cachedProfileUpdates
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.toList
import org.junit.Assert.*
import org.junit.Test

class CachedProfileUpdatesTest {
    private val id = UserId("avatar-fixture")

    private fun profile(hash: String?) = UserProfile(id, "Fixture", null, photoHash = hash)

    @Test
    fun cachedAvatarMetadataIsPublishedBeforeNetworkStarts() = runBlocking {
        val fresh = CompletableDeferred<UserProfile>()
        val shown = CompletableDeferred<Map<UserId, UserProfile>>()
        val cached = profile("a".repeat(64))
        val screens = mutableListOf<Map<UserId, UserProfile>>()
        val job = launch {
            cachedProfileUpdates(listOf(id), { mapOf(id to cached) }, { fresh.await() }).collect {
                screens += it
                shown.complete(it)
            }
        }
        assertEquals(cached, shown.await()[id])
        assertFalse(job.isCompleted)
        fresh.complete(profile("b".repeat(64)))
        job.join()
        assertEquals("b".repeat(64), screens.last()[id]?.photoHash)
    }

    @Test
    fun slowProfileDoesNotHoldUpOtherAvatarsAndIdsAreDeduplicated() = runBlocking {
        val fast = UserId("fast-fixture")
        val slowGate = CompletableDeferred<UserProfile>()
        val fastShown = CompletableDeferred<Unit>()
        val calls = mutableListOf<UserId>()
        val job = launch {
            cachedProfileUpdates(
                    listOf(id, fast, fast),
                    { emptyMap<UserId, UserProfile>() },
                    { peer ->
                        calls += peer
                        if (peer == id) slowGate.await()
                        else UserProfile(fast, "Fast", null, photoHash = "c".repeat(64))
                    },
                )
                .collect { if (fast in it) fastShown.complete(Unit) }
        }
        fastShown.await()
        assertFalse(job.isCompleted)
        assertEquals(1, calls.count { it == fast })
        slowGate.complete(profile(null))
        job.join()
    }

    @Test
    fun failedRefreshKeepsCachedPhotoButConfirmedRemovalClearsHash() = runBlocking {
        val old = profile("a".repeat(64))
        val failed = cachedProfileUpdates(listOf(id), { mapOf(id to old) }, { null }).toList()
        assertEquals(old, failed.last()[id])
        val removed =
            cachedProfileUpdates(listOf(id), { mapOf(id to old) }, { profile(null) }).toList()
        assertNull(removed.last()[id]?.photoHash)
    }

    @Test
    fun cancellingRefreshCannotPublishLateMetadata() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val screens = mutableListOf<Map<UserId, UserProfile>>()
        val job = launch {
            cachedProfileUpdates(
                    listOf(id),
                    { mapOf(id to profile("a".repeat(64))) },
                    {
                        started.complete(Unit)
                        awaitCancellation()
                    },
                )
                .collect { screens += it }
        }
        started.await()
        job.cancelAndJoin()
        assertEquals(1, screens.size)
        assertEquals("a".repeat(64), screens.single()[id]?.photoHash)
    }
}
