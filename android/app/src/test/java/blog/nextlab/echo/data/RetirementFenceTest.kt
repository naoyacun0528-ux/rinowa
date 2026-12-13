package blog.nextlab.echo.data

import java.io.IOException
import org.junit.Assert.*
import org.junit.Test

class RetirementFenceTest {
    @Test
    fun unknownOrFailedStorageCannotOpenTheWriteBarrier() {
        val fence = RetirementFence()
        assertTrue(fence.blocked("synthetic"))
        assertThrows(IOException::class.java) {
            fence.initialize { throw IOException("synthetic") }
        }
        assertFalse(fence.ready)
        assertTrue(fence.blocked("synthetic"))
        fence.initialize { setOf("deleted") }
        assertTrue(fence.ready)
        assertTrue(fence.blocked("deleted"))
        assertFalse(fence.blocked("active"))
    }

    @Test
    fun initialReadIsCachedAndRetirementDoesNotAffectAnotherOwner() {
        val fence = RetirementFence()
        var reads = 0
        repeat(4) {
            fence.initialize {
                reads++
                emptySet()
            }
        }
        assertEquals(1, reads)
        fence.mark("deleted")
        assertTrue(fence.blocked("deleted"))
        assertFalse(fence.blocked("active"))
        fence.cancel("deleted")
        assertFalse(fence.blocked("deleted"))
    }
}
