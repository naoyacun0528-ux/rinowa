package net.rinowa.app.data

import org.junit.Assert.assertEquals
import org.junit.Test

class SenderNameTest {
    @Test
    fun mineIsAlwaysMe() {
        assertEquals("自分", resolveSenderName(true, null, false, "…"))
    }

    @Test
    fun aResolvedProfileWins() {
        assertEquals("Synthetic", resolveSenderName(false, "Synthetic", true, "…"))
    }

    @Test
    fun aMemberWhoseProfileIsStillLoadingKeepsTheLoadingName() {
        assertEquals("…", resolveSenderName(false, null, true, "…"))
    }

    @Test
    fun someoneNoLongerInTheConversationIsWithdrawn() {
        // 退会するとメンバーから外れ、プロフィールを引く相手に入らない。「…」のまま残してはいけない。
        assertEquals(WITHDRAWN_USER_NAME, resolveSenderName(false, null, false, "…"))
    }
}
