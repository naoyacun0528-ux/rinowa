package blog.nextlab.echo

import blog.nextlab.echo.auth.verifiedAccountDeletion
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class AccountDeletionTest {
    @Test
    fun failedOrCancelledProofLeavesAccountAndPushUntouched() = runBlocking {
        for (reason in listOf("cancelled", "wrong-account", "wrong-password", "network")) {
            val calls = mutableListOf<String>()
            val error = IllegalStateException(reason)
            val result =
                verifiedAccountDeletion(
                    verify = {
                        calls += "verify"
                        Result.failure(error)
                    },
                    forgetPush = { calls += "forget" },
                    delete = {
                        calls += "delete"
                        Result.success(Unit)
                    },
                )
            assertSame(error, result.exceptionOrNull())
            assertEquals(listOf("verify"), calls)
        }
    }

    @Test
    fun everyDeletionVerifiesFirstIncludingAnImmediateSecondAttempt() = runBlocking {
        val calls = mutableListOf<String>()
        repeat(2) {
            assertTrue(
                verifiedAccountDeletion(
                        verify = {
                            calls += "verify"
                            Result.success(Unit)
                        },
                        forgetPush = { calls += "forget" },
                        delete = {
                            calls += "delete"
                            Result.success(Unit)
                        },
                    )
                    .isSuccess
            )
        }
        assertEquals(listOf("verify", "forget", "delete", "verify", "forget", "delete"), calls)
    }

    @Test
    fun backupsAreErasedAfterProofAndBeforeTheAccountGoes() = runBlocking {
        val calls = mutableListOf<String>()
        val result =
            verifiedAccountDeletion(
                verify = {
                    calls += "verify"
                    Result.success(Unit)
                },
                eraseBackups = {
                    calls += "erase"
                    Result.success(Unit)
                },
                forgetPush = { calls += "forget" },
                delete = {
                    calls += "delete"
                    Result.success(Unit)
                },
            )
        assertTrue(result.isSuccess)
        assertEquals(listOf("verify", "erase", "forget", "delete"), calls)
    }

    @Test
    fun failedBackupErasureLeavesAccountAndPushUntouched() = runBlocking {
        val calls = mutableListOf<String>()
        val error = IllegalStateException("drive")
        val result =
            verifiedAccountDeletion(
                verify = {
                    calls += "verify"
                    Result.success(Unit)
                },
                eraseBackups = {
                    calls += "erase"
                    Result.failure(error)
                },
                forgetPush = { calls += "forget" },
                delete = {
                    calls += "delete"
                    Result.success(Unit)
                },
            )
        assertSame(error, result.exceptionOrNull())
        assertEquals(listOf("verify", "erase"), calls)
    }

    @Test
    fun unverifiedAccountNeverTouchesBackups() = runBlocking {
        val calls = mutableListOf<String>()
        verifiedAccountDeletion(
            verify = { Result.failure(IllegalStateException("cancelled")) },
            eraseBackups = {
                calls += "erase"
                Result.success(Unit)
            },
            forgetPush = { calls += "forget" },
            delete = { Result.success(Unit) },
        )
        assertTrue(calls.isEmpty())
    }
}
