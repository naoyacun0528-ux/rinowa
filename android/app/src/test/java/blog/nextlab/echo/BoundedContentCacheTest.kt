package blog.nextlab.echo

import blog.nextlab.echo.data.BoundedMemoryCache
import org.junit.Assert.*
import org.junit.Test

class BoundedContentCacheTest {
    @Test
    fun `payload budget evicts the least recently read entry and replaces weights`() {
        val cache = BoundedMemoryCache<String, String>(10, 8) { it.length.toLong() }
        cache["a"] = "aaaa"
        cache["b"] = "bbbb"
        assertEquals("aaaa", cache["a"])
        cache["c"] = "cccc"
        assertNull(cache["b"])
        assertEquals("aaaa", cache["a"])
        cache["a"] = "a"
        cache["d"] = "ddd"
        assertEquals("cccc", cache["c"])
        cache["oversized"] = "x".repeat(9)
        assertNull(cache["oversized"])
    }

    @Test
    fun `account erasure removes only matching keys`() {
        val cache = BoundedMemoryCache<String, String>(2)
        cache["alice:room"] = "a"
        cache["bob:room"] = "b"
        cache.removeIf { it.startsWith("alice:") }
        assertNull(cache["alice:room"])
        assertEquals("b", cache["bob:room"])
    }
}
