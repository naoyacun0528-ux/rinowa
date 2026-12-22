package net.rinowa.app

import net.rinowa.app.auth.verifiedAccountDeletion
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
                    eraseData = {
                    calls += "data"
                    Result.success(Unit)
                },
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
                        eraseData = {
                    calls += "data"
                    Result.success(Unit)
                },
                        delete = {
                            calls += "delete"
                            Result.success(Unit)
                        },
                    )
                    .isSuccess
            )
        }
        assertEquals(listOf("verify", "data", "delete", "verify", "data", "delete"), calls)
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
                eraseData = {
                    calls += "data"
                    Result.success(Unit)
                },
                delete = {
                    calls += "delete"
                    Result.success(Unit)
                },
            )
        assertTrue(result.isSuccess)
        assertEquals(listOf("verify", "erase", "data", "delete"), calls)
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
                eraseData = {
                    calls += "data"
                    Result.success(Unit)
                },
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
            eraseData = {
                    calls += "data"
                    Result.success(Unit)
                },
            delete = { Result.success(Unit) },
        )
        assertTrue(calls.isEmpty())
    }

    /** データを消したあとで止まったら、端末をまた使える状態へ戻す。アカウントは消さない。 */
    @Test
    fun aDeletionThatStopsHalfwayRestoresTheDevice() = runBlocking {
        for (failing in listOf("data", "delete")) {
            val calls = mutableListOf<String>()
            suspend fun step(name: String): Result<Unit> {
                calls += name
                return if (name == failing) Result.failure(IllegalStateException(name))
                else Result.success(Unit)
            }
            val result =
                verifiedAccountDeletion(
                    verify = { step("verify") },
                    eraseData = { step("data") },
                    delete = { step("delete") },
                    restore = { calls += "restore" },
                )
            assertEquals(failing, result.exceptionOrNull()?.message)
            assertEquals(
                if (failing == "data") listOf("verify", "data", "restore")
                else listOf("verify", "data", "delete", "restore"),
                calls,
            )
        }
    }
}
