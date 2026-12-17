package net.rinowa.app

import android.content.Context
import android.content.ContextWrapper
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.graphics.Bitmap
import android.os.StrictMode
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import net.rinowa.app.core.model.*
import net.rinowa.app.data.ProfilePhotos
import net.rinowa.app.data.ThreadCache
import net.rinowa.app.data.enableSecureDeletion
import com.google.firebase.firestore.FirebaseFirestore
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** 作り物だけを使う。ログイン中の人のメッセージや画像は見ない。 */
@RunWith(AndroidJUnit4::class)
class EntryCacheTest {
    @Test
    fun secureDeleteConfigurationWorksOnThisPlatform() {
        SQLiteDatabase.create(null).use { db ->
            db.enableSecureDeletion()
            db.rawQuery("PRAGMA secure_delete", null).use {
                assertTrue(it.moveToFirst())
                assertEquals(1, it.getInt(0))
            }
        }
    }

    @Test
    fun recentHistorySurvivesANewCacheInstance() {
        val base = ApplicationProvider.getApplicationContext<Context>()
        val isolated = base.createDeviceProtectedStorageContext()
        val folder = File(base.cacheDir, "recent-test-${UUID.randomUUID()}").apply { mkdirs() }
        val context =
            object : ContextWrapper(isolated) {
                override fun getDatabasePath(name: String) = File(folder, name)

                override fun openOrCreateDatabase(
                    name: String,
                    mode: Int,
                    factory: SQLiteDatabase.CursorFactory?,
                ) = SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name), factory)

                override fun openOrCreateDatabase(
                    name: String,
                    mode: Int,
                    factory: SQLiteDatabase.CursorFactory?,
                    errorHandler: DatabaseErrorHandler?,
                ) =
                    SQLiteDatabase.openOrCreateDatabase(
                        getDatabasePath(name).absolutePath,
                        factory,
                        errorHandler,
                    )
            }
        val owner = UserId("synthetic-recent-owner")
        val room = ConversationId("synthetic-recent-room")
        val rows =
            (1..75).map { index ->
                Message(
                    MessageId("fixture-$index"),
                    owner,
                    MessageContent.Text(MessageText("fixture text $index")),
                    index.toLong(),
                    true,
                    "Fixture",
                    MessageStatus.Read,
                )
            }
        try {
            ThreadCache(context).put(owner, room, rows)
            val reopened = ThreadCache(context).load(owner, room)
            assertEquals(rows.takeLast(60), reopened)
        } finally {
            folder.deleteRecursively()
        }
    }

    @Test
    fun readingSavedThreadDoesNotQueueBehindTheWriterMonitor() {
        val base = ApplicationProvider.getApplicationContext<Context>()
        val isolated = base.createDeviceProtectedStorageContext()
        val folder = File(base.cacheDir, "entry-test-${UUID.randomUUID()}").apply { mkdirs() }
        val context =
            object : ContextWrapper(isolated) {
                override fun getDatabasePath(name: String) = File(folder, name)

                override fun openOrCreateDatabase(
                    name: String,
                    mode: Int,
                    factory: SQLiteDatabase.CursorFactory?,
                ) = SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name), factory)

                override fun openOrCreateDatabase(
                    name: String,
                    mode: Int,
                    factory: SQLiteDatabase.CursorFactory?,
                    errorHandler: DatabaseErrorHandler?,
                ) =
                    SQLiteDatabase.openOrCreateDatabase(
                        getDatabasePath(name).absolutePath,
                        factory,
                        errorHandler,
                    )
            }
        val owner = UserId("synthetic-owner")
        val room = ConversationId("synthetic-room")
        val cache = ThreadCache(context)
        val message =
            Message(
                MessageId("synthetic-message"),
                owner,
                MessageContent.Text(MessageText("synthetic fixture")),
                1L,
                true,
                "Fixture",
                MessageStatus.Sent,
            )
        cache.put(owner, room, listOf(message))
        cache.forgetWarm(owner)
        val pool = Executors.newFixedThreadPool(2)
        val acquired = CountDownLatch(1)
        val release = CountDownLatch(1)
        try {
            pool.submit {
                synchronized(cache) {
                    acquired.countDown()
                    check(release.await(10, TimeUnit.SECONDS))
                }
            }
            check(acquired.await(5, TimeUnit.SECONDS))
            assertEquals(
                message.id,
                pool
                    .submit<MessageId> { cache.load(owner, room).single().id }
                    .get(2, TimeUnit.SECONDS),
            )
        } finally {
            release.countDown()
            pool.shutdownNow()
            folder.deleteRecursively()
        }
    }

    @Test
    fun drawingSavedAvatarDoesNotReadDiskOnTheMainThread(): Unit = runBlocking {
        val base = ApplicationProvider.getApplicationContext<Context>()
        val folder = File(base.cacheDir, "avatar-test-${UUID.randomUUID()}").apply { mkdirs() }
        val context =
            object : ContextWrapper(base) {
                override fun getFilesDir() = folder
            }
        val bitmap = Bitmap.createBitmap(256, 256, Bitmap.Config.ARGB_8888)
        @Suppress("DEPRECATION")
        val bytes =
            ByteArrayOutputStream()
                .also { bitmap.compress(Bitmap.CompressFormat.WEBP, 90, it) }
                .toByteArray()
        val hash = ContentHash.of(bytes).value
        // ProfilePhotos の公開の保存場所の約束は、IncomingCallService も使っている。
        File(folder, "avatars").apply { mkdirs() }.resolve("$hash.webp").writeBytes(bytes)
        // CI には google-services.json が無い。通信はしないので、中身はダミーでよい。
        if (com.google.firebase.FirebaseApp.getApps(base).isEmpty()) {
            com.google.firebase.FirebaseApp.initializeApp(
                base,
                com.google.firebase.FirebaseOptions.Builder()
                    .setApplicationId("1:1:android:1")
                    .setApiKey("unused")
                    .setProjectId("rinowa-test")
                    .build(),
            )
        }
        val photos = ProfilePhotos(context, FirebaseFirestore.getInstance())
        val peer = UserId("synthetic-avatar")
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.runOnMainSync {
            val previous = StrictMode.getThreadPolicy()
            try {
                StrictMode.setThreadPolicy(
                    StrictMode.ThreadPolicy.Builder().detectDiskReads().penaltyDeath().build()
                )
                photos.photo(peer, hash)
            } finally {
                StrictMode.setThreadPolicy(previous)
            }
        }
        withTimeout(5000) {
            while (photos.photo(peer, hash) == null) delay(10)
        }
        assertNotNull(photos.photo(peer, hash))
        assertNull(photos.photo(peer, null))
        folder.deleteRecursively()
    }
}
