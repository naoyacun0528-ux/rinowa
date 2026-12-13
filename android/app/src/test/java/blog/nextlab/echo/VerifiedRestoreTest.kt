package blog.nextlab.echo

import blog.nextlab.echo.backup.BackupArchive
import blog.nextlab.echo.backup.restoreVerifiedArchive
import blog.nextlab.echo.core.model.UserId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class VerifiedRestoreTest {
    private val alice = UserId("synthetic-alice")
    private val bob = UserId("synthetic-bob")
    private val archive = BackupArchive.write(alice, 1, emptyList(), "sdk-key-export").toByteArray()

    @Test
    fun wrongOwnerCannotImportKeysOrMergeMessages() = runBlocking {
        var imported = false
        var merged = false
        val failure = runCatching {
            restoreVerifiedArchive(archive, { bob }, { imported = true }, { merged = true })
        }
            .exceptionOrNull()
        assertTrue(failure is IllegalStateException)
        assertFalse(imported)
        assertFalse(merged)
    }

    @Test
    fun ownerChangeDuringImportCannotMerge() = runBlocking {
        var owner: UserId? = alice
        var merged = false
        val failure = runCatching {
            restoreVerifiedArchive(archive, { owner }, { owner = null }, { merged = true })
        }
            .exceptionOrNull()
        assertTrue(failure is IllegalStateException)
        assertFalse(merged)
    }

    @Test
    fun malformedArchiveIsRejectedBeforeAnySideEffect() = runBlocking {
        var touched = false
        val failure = runCatching {
            restoreVerifiedArchive(
                "{}".toByteArray(),
                { alice },
                { touched = true },
                { touched = true },
            )
        }
            .exceptionOrNull()
        assertNotNull(failure)
        assertFalse(touched)
    }

    @Test
    fun importCancellationPropagatesWithoutMerging() = runBlocking {
        var merged = false
        val failure = runCatching {
            restoreVerifiedArchive(
                archive,
                { alice },
                { throw CancellationException() },
                { merged = true },
            )
        }
            .exceptionOrNull()
        assertTrue(failure is CancellationException)
        assertFalse(merged)
    }

    @Test
    fun verifiedRestoreImportsBeforeMerging() = runBlocking {
        val sequence = mutableListOf<String>()
        assertEquals(
            0,
            restoreVerifiedArchive(
                archive,
                { alice },
                { sequence += "keys" },
                { sequence += "messages" },
            ),
        )
        assertEquals(listOf("keys", "messages"), sequence)
    }
}
