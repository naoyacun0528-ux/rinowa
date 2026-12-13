package blog.nextlab.echo

import blog.nextlab.echo.ui.chat.LatestScrollPolicy
import blog.nextlab.echo.ui.chat.ScrollFrameBudget
import org.junit.Assert.*
import org.junit.Test

class ChatScrollPolicyTest {
    @Test
    fun insertedBubbleAndAutomaticAnimationNeverDisableFollowing() {
        val policy = LatestScrollPolicy()
        assertTrue(policy.onScroll(false, false, false))
        assertTrue(policy.onScroll(false, true, false))
        assertTrue(policy.onScroll(false, true, true))
        assertTrue(policy.onScroll(false, false, true))
        // 最後の動きの途中で、別の吹き出しが復号されて大きくなる。
        assertTrue(policy.onScroll(false, true, false))
    }

    @Test
    fun dragAndFlingPreserveHistoryUntilUserReturnsToBottomOrJumps() {
        val policy = LatestScrollPolicy()
        assertFalse(policy.onScroll(true, true, false))
        assertFalse(policy.onScroll(false, true, false))
        assertFalse(policy.onScroll(false, false, false))
        assertFalse(policy.onScroll(false, true, false))
        assertTrue(policy.onScroll(true, true, true))
        assertTrue(policy.onScroll(false, false, true))
        assertFalse(policy.onScroll(true, true, false))
        policy.onScroll(false, false, false)
        policy.follow()
        assertTrue(policy.onScroll(false, true, false))
    }

    @Test
    fun healthyFramesAndOneSlowFrameKeepBlurAtEveryRefreshRate() {
        for (deadline in listOf(8_333_333L, 11_111_111L, 16_666_666L)) {
            val budget = ScrollFrameBudget()
            repeat(35) { assertFalse(budget.record(deadline / 2, deadline)) }
            assertFalse(budget.record(deadline * 3, deadline))
            repeat(30) { assertFalse(budget.record(deadline / 2, deadline)) }
        }
    }

    @Test
    fun sustainedOverrunsEnableLightModeButStartupAndInvalidSamplesDoNot() {
        for (deadline in listOf(8_333_333L, 11_111_111L, 16_666_666L)) {
            val budget = ScrollFrameBudget()
            assertFalse(budget.record(99_000_000, 0))
            var elapsed = 0L
            var simplifiedAt = 0L
            while (elapsed < 900_000_000L && simplifiedAt == 0L) {
                val duration = deadline * 2
                elapsed += duration
                if (budget.record(duration, deadline)) simplifiedAt = elapsed
            }
            assertTrue("判定はフレーム数ではなく約600ms", simplifiedAt in 600_000_000L..700_000_000L)
        }
    }
}
