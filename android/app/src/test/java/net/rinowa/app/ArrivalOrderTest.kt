package net.rinowa.app

import net.rinowa.app.crypto.inArrivalOrder
import org.junit.Assert.assertEquals
import org.junit.Test

/** 受信箱の封筒は、文書の id ではなく、届いた順に渡す。 */
class ArrivalOrderTest {
    @Test
    fun lettersAreHandedOverInTheOrderTheyArrived() {
        val rows = listOf("d" to (5L to 0), "b" to (1L to 900), "x" to null, "c" to (1L to 900), "a" to (1L to 5))
        assertEquals(listOf("a", "b", "c", "d", "x"), inArrivalOrder(rows) { it.second }.map { it.first })
    }
}
