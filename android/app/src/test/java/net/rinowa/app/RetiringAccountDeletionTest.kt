package net.rinowa.app

import net.rinowa.app.auth.retireAndDeleteAccount
import net.rinowa.app.auth.verifiedAccountDeletion
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** 本番の退会経路と同じ段階を通し、各障害で消去予定と認証状態がどう残るか検査する。 */
class RetiringAccountDeletionTest {
    private class Account {
        var retired = false
        var identity = true
        var local = true
        var signedOut = false
        var failAt: String? = null
        val steps = mutableListOf<String>()

        private fun stage(name: String) {
            steps += name
            if (failAt == name) throw IOException(name)
        }

        suspend fun delete() =
            retireAndDeleteAccount(
                mark = {
                    stage("mark")
                    retired = true
                },
                deleteIdentity = {
                    stage("auth")
                    identity = false
                },
                cancelMark = {
                    stage("cancel")
                    retired = false
                },
                eraseLocal = {
                    stage("erase")
                    local = false
                    retired = false
                },
                publishSignedOut = {
                    steps += "publish"
                    signedOut = true
                },
            )
    }

    @Test
    fun aMarkerWriteFailureNeverReachesTheIdentity() = runBlocking {
        val account = Account().apply { failAt = "mark" }
        try {
            account.delete()
        } catch (_: IOException) {
            /* 想定する書込障害。状態を以下で確認する。 */
        }
        assertEquals(listOf("mark"), account.steps)
        assertTrue(account.identity)
        assertTrue(account.local)
        assertFalse(account.retired)
    }

    @Test
    fun failedIdentityDeletionCancelsTheMarkerAndKeepsLocalData() = runBlocking {
        val account = Account().apply { failAt = "auth" }
        try {
            account.delete()
        } catch (_: IOException) {
            /* 失敗後に消去しないことを検査する。 */
        }
        assertEquals(listOf("mark", "auth", "cancel"), account.steps)
        assertTrue(account.identity)
        assertTrue(account.local)
        assertFalse(account.retired)
        assertFalse(account.signedOut)
    }

    @Test
    fun failedLocalEraseKeepsTheMarkerForRestartAndPublishesSignedOut() = runBlocking {
        val account = Account().apply { failAt = "erase" }
        try {
            account.delete()
        } catch (_: IOException) {
            /* 起動時の再試行用マーカーを残す。 */
        }
        assertEquals(listOf("mark", "auth", "erase", "publish"), account.steps)
        assertFalse(account.identity)
        assertTrue(account.local)
        assertTrue(account.retired)
        assertTrue(account.signedOut)
    }

    @Test
    fun aFailedRollbackDoesNotReplaceTheOriginalIdentityFailure() = runBlocking {
        val original = IOException("auth")
        val rollback = IOException("cancel")
        var reported: Exception? = null
        try {
            retireAndDeleteAccount({}, { throw original }, { throw rollback }, {}, {})
        } catch (failure: IOException) {
            reported = failure
        }
        // Coroutineのスタック復元が例外を複製する場合も、元の原因を失わない。
        assertTrue(reported === original || reported?.cause === original)
        assertSame(rollback, original.suppressed.single())
    }

    @Test
    fun cancellingTheScreenAfterRemoteDeletionStillFinishesLocalErase() = runBlocking {
        val entered = CompletableDeferred<Unit>()
        val continueErase = CompletableDeferred<Unit>()
        var erased = false
        var published = false
        val job = launch {
            retireAndDeleteAccount(
                {},
                {
                    entered.complete(Unit)
                    continueErase.await()
                },
                {},
                { erased = true },
                { published = true },
            )
        }
        entered.await()
        job.cancel()
        continueErase.complete(Unit)
        job.join()
        assertTrue(erased)
        assertTrue(published)
    }

    @Test
    fun theVerifiedProductionFlowKeepsItsOrderingAcrossAnAuthFailureAndRetry() = runBlocking {
        val account = Account().apply { failAt = "auth" }
        suspend fun attempt(): Result<Unit> =
            verifiedAccountDeletion(
                verify = {
                    account.steps += "verify"
                    Result.success(Unit)
                },
                eraseBackups = {
                    account.steps += "backup"
                    Result.success(Unit)
                },
                eraseData = {
                    account.steps += "push"
                    Result.success(Unit)
                },
                delete = {
                    try {
                        account.delete()
                        Result.success(Unit)
                    } catch (error: IOException) {
                        Result.failure(error)
                    }
                },
            )
        assertTrue(attempt().isFailure)
        assertTrue(account.local)
        assertFalse(account.retired)
        account.failAt = null
        assertTrue(attempt().isSuccess)
        assertEquals(
            listOf(
                "verify",
                "backup",
                "push",
                "mark",
                "auth",
                "cancel",
                "verify",
                "backup",
                "push",
                "mark",
                "auth",
                "erase",
                "publish",
            ),
            account.steps,
        )
        assertFalse(account.identity)
        assertFalse(account.local)
    }
}
