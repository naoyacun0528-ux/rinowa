package net.rinowa.app.data

import android.app.ActivityManager
import android.content.ComponentCallbacks2
import android.content.Context
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import net.rinowa.app.cancellableResult
import net.rinowa.app.core.model.ContentHash
import net.rinowa.app.core.model.MediaId
import net.rinowa.app.crypto.CryptoProblems
import net.rinowa.app.media.MediaCipher
import net.rinowa.app.media.MediaStoreClient
import com.google.firebase.firestore.FirebaseFirestore
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext

/**
 * 写真と動画そのもの。
 *
 * バイト列は XServer の保管庫に暗号化して置く（docs/MEDIA_ARCHITECTURE.md §2）。 以前は Firestore
 * のドキュメントに入れていたが、それは写真が数百KBのうちだけの話で、 オリジナルや動画を送った瞬間に破綻する（1MB上限、バイト範囲の概念が無い）。 古い写真はいまも Firestore
 * にあり、そこから読む。鍵を持たないメッセージがそれ（[fetch]）。
 *
 * ファイルごとに乱数の鍵を作り、鍵は封をしたメッセージの中を通る。だから保管庫には
 * **サーバーを運用する者にも読めない**バイト列だけが残る。新しい保管ファイルには会話の参加者確認もある。過去の所有者不明ファイルは
 * 鍵による制限を残し、所有者を確認できる参照だけを順次紐づける。
 *
 * 代わりに §3 が柱にしていたものを1つ捨てた。鍵がファイルごとに乱数だと、同じ写真を 2回送っても暗号文が変わり、id も別になる＝**送信者をまたいだ重複排除は無い**。
 * 残すには鍵を平文から導く必要があり、そうするとサーバー上で同一ファイルが同一になる ＝どの利用者が同じ写真を持っているかがサーバーに分かる。§3 自身がそれを重複排除の
 * 代償として挙げていた。保管庫を暗号化したいま、その代償は払う価値が無いので逆を取る。 1回の送信の中での重複排除は、送る前に id を照会するので今も効く。
 *
 * 取得したものは `filesDir/media/<id>` に置いて以後そこから読む。届いた暗号文は ハッシュを取り、要求した id と合わなければ捨てる（id そのものが検査になるので、
 * サーバーが正しいものを返すことを信用しなくてよい）。復号でもう一度、区間ごとに、 サーバーが持っていない鍵で検査される。
 */
class MediaRepository(
    private val context: Context,
    private val db: FirebaseFirestore,
    /** Firebase の無いビルドでは null。その場合は取得済みの写真だけが読める。 */
    private val store: MediaStoreClient? = null,
) {

    // ここを cacheDir へ移そうとして、実機で写真が出なくなった。原因を掴めて
    // いないので戻す。**掴めていない変更を残さない。**
    // 置き場所の話そのものは正しい（MediaBudget を参照）ので、原因が分かってから
    // もう一度やる。
    private val directory = File(context.filesDir, DIR)
    private val diskScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val diskGate = Any()
    private val diskPins = ConcurrentHashMap<Any, MutableSet<String>>()
    private var delayedDiskTrim: Job? = null

    init {
        trimDiskCache()
    }

    /** 保存のたびに数え直す。再生中・書き出し中の動画と、準備中のファイルは消さない。 */
    fun trimDiskCache() {
        diskScope.launch {
            synchronized(diskGate) {
                MediaBudget.prune(
                    directory,
                    MediaBudget.bytesFor(context),
                    diskPins.values.flatMap { it }.toSet(),
                )
                delayedDiskTrim?.cancel()
                delayedDiskTrim = diskScope.launch {
                    delay(120_001)
                    synchronized(diskGate) {
                        MediaBudget.prune(
                            directory,
                            MediaBudget.bytesFor(context),
                            diskPins.values.flatMap { it }.toSet(),
                        )
                    }
                }
            }
        }
    }

    fun pinFile(id: MediaId, owner: Any): File? =
        synchronized(diskGate) {
            fileOf(id)?.also {
                diskPins.computeIfAbsent(owner) { ConcurrentHashMap.newKeySet() }.add(id.value)
            }
        }

    fun releaseFiles(owner: Any) {
        diskPins.remove(owner)
        trimDiskCache()
    }

    /** メモリに置いていい画素の合計。端末で変える（[memoryBudgetFor]）。 */
    private val budgetBytes = memoryBudgetFor(context)

    /**
     * デコード済みの画像。同じ写真を通り過ぎるたびにデコードし直さないため。
     *
     * 上限はバイト数で測る。**枚数では測れない。** 1枚は小さなサムネイルから 2048x1536＝約12.6MBまであって、桁が違う。「5枚まで」は、ある会話では 60MB
     * を許し、別の会話では1MB も持てない。上限として何も言っていない。
     *
     * ここに入るのは復号済みの画素そのもので、API 26 以降はネイティブヒープにある。 だから Java ヒープの OutOfMemoryError
     * より先に低メモリキラーが来る。利用者から 見ると「会話を開いていたら急にホームに戻った」で、理由はどこにも出ない。
     * 上限が無かった頃に起きていたのはこれ。捨てて失うのはデコードの時間だけで、 写真そのものはディスクにある。
     */
    private val decoded =
        object : LruCache<String, ImageBitmap>(budgetBytes) {
            // 幅×高さ×4。[cached] は Options を渡さずにデコードするので画素は ARGB_8888、
            // 1画素4バイト。桁が合っていればよく、正確である必要は無い。
            override fun sizeOf(key: String, value: ImageBitmap): Int =
                (value.width.toLong() * value.height * 4L)
                    .coerceIn(1L, Int.MAX_VALUE.toLong())
                    .toInt()
        }
    private val touchedAt = ConcurrentHashMap<String, Long>()

    /**
     * **恒久的に**無いと分かっている id。毎フレーム取りに行かないため。
     *
     * ここに入れてよいのは、もう一度頼んでも同じ答えしか返らないものだけ。 ハッシュが合わない、鍵が開かない、昔の置き場にも無い。**圏外や通信の失敗は 入れない。**
     * 一度の失敗で「この写真は存在しない」にしてしまうと、電波が 戻ってもサムネイルがぼけたまま、押しても何も起きない写真になる。
     */
    private val absent = ConcurrentHashMap<String, Boolean>()

    /**
     * id ごとの錠。同じ写真を同時に2回取りに行かせない。
     *
     * 1つの id に対して `<id>.sealed` も平文も1本しかなく、書き込みは追記ではなく 切り詰め。同時に走ると片方が相手の書きかけを上書きし、失敗した側が相手の
     * 書いた平文を消して「無い」と記録する＝以後そのプロセスでは二度と取れない。 吹き出しとビューア、動画の「保存」と「共有」で普通に起きる。
     *
     * 終わった id も外さない。外した瞬間に別の呼び出しが新しい錠を作り、2本が 同時に走れてしまう。id ごとの Mutex 1個は絵1枚に比べれば無い。
     */
    private val fetching = ConcurrentHashMap<String, Mutex>()

    /**
     * 送信側がメッセージに入れる必要があるもの。
     *
     * [sealedBytes] は**暗号化後**の大きさ。範囲要求で動画を読む再生側は、これを 知らないと何も探せない。動画1本につき1往復増やす代わりに一緒に運ぶ。
     */
    class Stored(
        val id: MediaId,
        val key: ByteArray,
        val byteCount: Int,
        val sealedBytes: Long = 0,
    )

    /**
     * すでに端末にある写真。通信は一切しない。
     *
     * ここは原寸のまま読む。**吹き出しは 240dp しか要らないので間引けそうに見えるが、 間引けない。** 同じ1枚がそのまま全画面ビューアのピンチ拡大に渡り、さらに
     * 「保存」「共有」でギャラリーに書き出されるところまで行く（ChatPhotoViewer）。 inSampleSize は半分刻みなので、長辺2048の写真は一段でも1024になり、
     * 全画面より粗い絵を保存させることになる。用途で分けるなら、吹き出し用と原寸用を 呼び分けるところまで含めて変える必要がある。
     */
    fun cached(id: MediaId): ImageBitmap? {
        if (!id.isWellFormed) return null
        // 描画中はメモリだけを見る。ディスクの読み出しとデコードはfetchのIO処理へ回す。
        if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper())
            return decoded.get(id.value)
        // get は「最近使った」を進める。スクロールで戻ってきた写真が、通り過ぎただけの
        // 写真より先に捨てられないように。
        decoded.get(id.value)?.let {
            touch(fileFor(id))
            return it
        }
        val file = fileFor(id).takeIf(File::exists) ?: return null
        // 手元の複製がデコードできなければ「無い」として取り直す。
        val bitmap =
            SafeBitmap.decode(file, SafeBitmap.PHOTO) ?: return null
        touch(file)
        return bitmap.asImageBitmap().also { decoded.put(id.value, it) }
    }

    /**
     * 詰まってきたので画素を手放す。
     *
     * **いまはどこからも呼ばれていない。** Application の onTrimMemory / onLowMemory から ここへ繋いで初めて効く（[forgetDecoded]
     * も同じ）。繋がなくても上限では抑えるが、 「他のアプリのために先に譲る」は OS に言われた時にしかできない。
     *
     * 段はそのまま OS の言い分に従う。まだ動いている段（RUNNING_*）では減らすだけ。 画面が隠れたか背景に回ったか本当に危ない段（15以上）では全部返す。**会話を
     * 閉じただけでは何も起きない**ので、開きっぱなしの端末はここまで来ない。
     */
    fun trimMemory(level: Int) {
        when {
            level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL -> decoded.evictAll()
            level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW ->
                decoded.trimToSize(budgetBytes / 4)
            else -> decoded.trimToSize(budgetBytes / 2)
        }
        android.util.Log.i(TAG, "trim($level) 後に持っている画素: ${decoded.size() / 1024}KB")
    }

    /** 全部返す。onLowMemory 相当。 */
    fun forgetDecoded() {
        decoded.evictAll()
    }

    /** 退会時にメモリ上の画素・状態と、端末へ展開した平文メディアをまとめて消す。 */
    fun eraseLocalCache() {
        synchronized(diskGate) {
            delayedDiskTrim?.cancel()
            delayedDiskTrim = null
            diskPins.clear()
            decoded.evictAll()
            absent.clear()
            touchedAt.clear()
            check(!directory.exists() || directory.deleteRecursively()) { "media_disk_cleanup_failed" }
        }
    }

    fun isKnownMissing(id: MediaId): Boolean = absent[id.value] == true

    /** 端末上の平文ファイル。ギャラリー保存や再生に渡す。 */
    fun fileOf(id: MediaId): File? =
        if (!id.isWellFormed) null else fileFor(id).takeIf(File::exists)?.also(::touch)

    /**
     * 最後に開いた時刻を進める。
     *
     * 捨てる順がこれで決まる。**届いた順ではない。** 古い写真でも、さっき 見返したものはまた見る。届いた順で捨てると、遡って見ていた会話の写真から 消えていく。
     */
    private fun touch(file: File) {
        val now = System.currentTimeMillis()
        if (now - (touchedAt[file.name] ?: 0) < 60_000) return
        touchedAt[file.name] = now
        cancellableResult { check(file.setLastModified(now)) { "media_touch_failed" } }
            .onFailure { CryptoProblems.record("media/touch", it) }
    }

    /**
     * 写真を画面に出せる状態にする。無ければ取りに行き、IO でデコードしてメモリに載せる。
     *
     * [cached] はメインスレッドではメモリしか見ないので、ここで載せないと本体が永久に出ない。
     *
     * @return 出せるようになったら true。
     */
    suspend fun load(id: MediaId, key: ByteArray? = null): Boolean {
        if (!id.isWellFormed) return false
        fetch(id, key)
        return withContext(Dispatchers.IO) { cached(id) != null }
    }

    /**
     * 端末に無いファイルを取りに行く。写真も動画も通る。デコードはしない。
     *
     * @param key 封をしたメッセージから来る。null は保管庫より前の写真で、その場合は Firestore から読む（そのメッセージはまだ2台の端末にあり、開ける必要がある）。
     * @return 新しく届いたら true。
     */
    suspend fun fetch(id: MediaId, key: ByteArray? = null): Boolean {
        // 相手が書いた id は、ファイル名にする前に形を確かめる（MediaId.isWellFormed を参照）。
        if (!id.isWellFormed) return false
        val tag = id.value.take(8)
        // あるかどうかはファイルで見る。cached はスレッドで答えが変わり、動画は画像でもない。
        if (fileFor(id).exists()) return false
        if (absent[id.value] == true) {
            // 届いた上で「これは違う／開かない」と分かったものだけがここに来る。
            // プロセスが生きている間だけの記憶なので、開き直せば消える。**それを
            // 言わないと、「押しても何も起きない」の理由が誰にも分からない。**
            android.util.Log.w(TAG, "$tag: 中身が合わなかった写真なので、もう試さない")
            return false
        }

        return fetching
            .computeIfAbsent(id.value) { Mutex() }
            .withLock {
                // 待っている間に、先に入ったほうが取り終えているかもしれない。
                if (fileFor(id).exists()) return@withLock false
                if (absent[id.value] == true) return@withLock false

                if (key == null) {
                    absent[id.value] = true
                    return@withLock false
                }
                val loaded = fetchStored(id, key)
                if (loaded) trimDiskCache()
                loaded
            }
    }

    private suspend fun fetchStored(id: MediaId, key: ByteArray): Boolean {
        val client =
            store
                ?: run {
                    // Firebase の無いビルドではここに来る。**黙って false を返していたので、
                    // 「押しても何も起きない」としか見えなかった。**
                    android.util.Log.w(TAG, "${id.value.take(8)}: 保管庫の接続が無い")
                    return false
                }
        val sealed = File(directory, id.value + SEALED_SUFFIX)

        val ok =
            withContext(Dispatchers.IO) {
                directory.mkdirs()
                client
                    .download(id.value, sealed)
                    .onFailure {
                        // これが無いと「圏外」「消された」「ルールに拒否された」が、
                        // どこにも説明の無い1つの灰色い箱になる。
                        android.util.Log.w(TAG, "download " + id.value.take(8) + " failed", it)
                    }
                    .isSuccess
            }
        if (!ok) {
            // ここで absent を立てない。落ちた理由のほとんどは圏外か一時的なもので、
            // 次に頼めば取れる。恒久的に無いものは、下の2つ（ハッシュ違い・鍵が
            // 開かない）で捕まえる。
            sealed.delete()
            return false
        }

        // id は暗号文のハッシュ。合わないバイト列は、サーバーが何と言おうと
        // 要求したファイルではない。
        if (hashOf(sealed) != id.value) {
            android.util.Log.w(TAG, "hash mismatch for " + id.value.take(8))
            sealed.delete()
            absent[id.value] = true
            return false
        }

        // 横に書いてから名前を付け替える。fileFor(id) へ直に書くと、開いた時点で
        // 元の中身が消え、途中で失敗すれば半分の写真がその名前で残る。同じ
        // ディレクトリなので付け替えはその場で終わる。
        val staged = File(directory, id.value + PART_SUFFIX)
        val opened =
            withContext(Dispatchers.IO) {
                cancellableResult {
                    MediaCipher.open(sealed, key).use { plain ->
                        staged.outputStream().use(plain::copyTo)
                    }
                    check(staged.renameTo(fileFor(id))) { "復号したファイルを置けません" }
                }
                    // 開かない鍵は本物の失敗なので見えないといけない。メッセージと
                    // オブジェクトが食い違っているということで、再試行では直らない。
                    .onFailure { android.util.Log.w(TAG, "decrypt failed", it) }
                    .isSuccess
            }
        sealed.delete()

        if (!opened) {
            // 消すのは自分が書きかけたものだけ。すでにそこにある平文は、今回の
            // 復号が失敗したこととは関係が無い。
            staged.delete()
            absent[id.value] = true
            return false
        }
        return true
    }

    /**
     * 途切れたら、届いた所から続ける。サーバーが断った（容量の上限など）ときは続けない。
     *
     * 数百MBの動画は、一度も途切れずには送り終わらない。以前は1回の途切れで失敗にしていた。
     */
    private suspend fun uploadPersistently(upload: suspend () -> Result<Unit>) {
        repeat(UPLOAD_ATTEMPTS - 1) { attempt ->
            val failure = upload().exceptionOrNull() ?: return
            if (failure is kotlinx.coroutines.CancellationException || failure is net.rinowa.app.media.MediaRefused)
                throw failure
            delay(1_000L shl attempt)
        }
        upload().getOrThrow()
    }

    /**
     * 写真を暗号化して送り、メッセージが運ぶべきものを返す。
     *
     * 送信はメッセージより先。逆だと、まだ無いバイト列を指すメッセージが画面に出る。
     */
    suspend fun publish(bytes: ByteArray, conversation: String): Result<Stored> =
        cancellableResult {
            val client = store ?: error("写真の保存先が使えません")
            val key = MediaCipher.newKey()

            val sealed =
                withContext(Dispatchers.IO) {
                    directory.mkdirs()
                    File.createTempFile("upload", null, directory)
                }

            val id =
                try {
                    val id = withContext(Dispatchers.IO) { MediaCipher.seal(bytes, sealed, key) }

                    // まず手元に、メッセージが運ぶのと同じ id で置く。送信が成功してもしなくても
                    // 送信者には自分の写真がすぐ見えるべきで、そもそも端末にあるものなので。
                    withContext(Dispatchers.IO) { fileFor(MediaId(id)).writeBytes(bytes) }
                    decoded.remove(id)
                    absent.remove(id)

                    uploadPersistently { client.upload(id, sealed, conversation = conversation) }
                    trimDiskCache()
                    id
                } finally {
                    sealed.delete()
                }

            Stored(MediaId(id), key, bytes.size)
        }

    /**
     * すでにディスク上にあるファイル（変換済みの動画）を暗号化して送る。
     *
     * バイト配列版と分けているのは、動画が数百MBになるから。暗号化のために丸ごと メモリに読むと中位機では殺される。ここは全部ストリームで流す。
     */
    suspend fun publishFile(
        source: File,
        conversation: String,
        onProgress: (Long, Long) -> Unit = { _, _ -> },
    ): Result<Stored> = cancellableResult {
        val client = store ?: error("動画の保存先が使えません")
        val key = MediaCipher.newKey()

        val sealed =
            withContext(Dispatchers.IO) {
                directory.mkdirs()
                File.createTempFile("upload", null, directory)
            }

        try {
            val id = withContext(Dispatchers.IO) { MediaCipher.seal(source, sealed, key) }

            // メッセージが運ぶ id で手元にも置く。送信者が、いま送った動画を
            // 取り直さずに再生できるように。
            withContext(Dispatchers.IO) { source.copyTo(fileFor(MediaId(id)), overwrite = true) }

            uploadPersistently {
                client.upload(id, sealed, conversation = conversation, onProgress = onProgress)
            }
            trimDiskCache()
            Stored(MediaId(id), key, source.length().toInt(), sealed.length())
        } finally {
            sealed.delete()
        }
    }

    /**
     * 送信者が選んだ、手を加えていないファイルを送る。
     *
     * メモリに読まずに流す（オリジナルはMB単位で、しかも同じ端末がこのあと表示する）。 他と同じく専用の鍵で暗号化するので、サーバーにはもう1つ読めない塊が増えるだけ。
     */
    suspend fun publishOriginal(source: java.io.InputStream, conversation: String): Result<Stored> =
        cancellableResult {
            val client = store ?: error("写真の保存先が使えません")
            val key = MediaCipher.newKey()

            val plain =
                withContext(Dispatchers.IO) {
                    directory.mkdirs()
                    File.createTempFile("original", null, directory).also { file ->
                        file.outputStream().use { out -> source.copyTo(out) }
                    }
                }
            val sealed =
                withContext(Dispatchers.IO) {
                    File.createTempFile("sealed", null, directory)
                }

            try {
                val id = withContext(Dispatchers.IO) { MediaCipher.seal(plain, sealed, key) }
                uploadPersistently {
                    client.upload(id, sealed, original = true, conversation = conversation)
                }
                Stored(MediaId(id), key, plain.length().toInt(), sealed.length())
            } finally {
                plain.delete()
                sealed.delete()
            }
        }

    /**
     * オリジナルを取りに行く。頼まれたときだけで、スレッドの表示では絶対に呼ばない。
     *
     * 保管庫は30日で消す（media_common.php）。過ぎれば失敗し、それが正直な結果。 圧縮版は残っていて、画面は「オリジナルは期限切れ」と言う。
     *
     * 返すファイルは**書き出すまでの置き場**でしかない。使い終わったら [discardOriginal] を呼ぶ。ここで消せないのは、書き出しがまだ始まっていないから。
     */
    suspend fun fetchOriginal(id: MediaId, key: ByteArray): Result<File> =
        if (!id.isWellFormed) Result.failure(IllegalArgumentException("写真の id が正しくありません")) else
        // 二度押しで同じ `<id>.sealed` を2本のダウンロードが奪い合わないように、
        // 取得と同じ錠を通す。
        fetching
            .computeIfAbsent(id.value) { Mutex() }
            .withLock {
                cancellableResult {
                    val client = store ?: error("写真の保存先が使えません")
                    val sealed = File(directory, id.value + SEALED_SUFFIX)
                    val plain = File(directory, id.value + ORIGINAL_SUFFIX)

                    try {
                        withContext(Dispatchers.IO) { directory.mkdirs() }
                        client.download(id.value, sealed, original = true).getOrThrow()
                        check(hashOf(sealed) == id.value) { "元のファイルが壊れています" }
                        withContext(Dispatchers.IO) {
                            MediaCipher.open(sealed, key).use { opened ->
                                plain.outputStream().use(opened::copyTo)
                            }
                        }
                        plain
                    } finally {
                        sealed.delete()
                    }
                }
            }

    /**
     * [fetchOriginal] が置いた一時ファイルを片付ける。
     *
     * 消すのは `<id>.original` だけ。これはギャラリーへ書き出すためにこのアプリが さっき作った複製で、写真そのものは圧縮版も保管庫のオリジナルも別にある。
     * 書き出しが終わったかを知っているのは頼んだ側なので、片付ける合図もそちらから。
     */
    fun discardOriginal(id: MediaId) {
        if (!id.isWellFormed) return
        File(directory, id.value + ORIGINAL_SUFFIX).delete()
    }

    /**
     * オリジナルを黙って送らない理由。
     *
     * docs/MEDIA_ARCHITECTURE.md では、両方の端末で「オリジナルを保存」が効くように 送信側が任意で無加工のファイルも上げる案だった。**そうはしていない。**
     * クラウドに置くのは圧縮版だけという指示があり、それが正しい。オリジナルは写真で 3〜15MB、動画なら数百MBで、それを溜める保管庫はこの設計が避けたかったもの。
     *
     * 結果として（ボタンを灰色にして隠すのではなく、はっきり書く）オリジナルは 撮った端末にしか無い。送信者は元から持っているので保存できるが、受け取った側に
     * あるのは圧縮版だけで、選ぶものが無い。サーバー側の `orig` 区分は、この クライアントからは使っていない。
     */
    private suspend fun hashOf(file: File): String =
        withContext(Dispatchers.IO) {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { source ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val read = source.read(buffer)
                    if (read <= 0) break
                    digest.update(buffer, 0, read)
                }
            }
            digest.digest().joinToString("") { "%02x".format(it) }
        }

    private fun fileFor(id: MediaId) = File(directory, id.value)

    internal companion object {
        private const val TAG = "Rinowa/media"
        private const val UPLOAD_ATTEMPTS = 6
        const val DIR = "media"

        /**
         * 端末に合わせた、メモリに置く画素の上限。
         *
         * memoryClass は「この端末がアプリ1つに許す Java ヒープ」の MB。画素そのものは API 26
         * 以降ネイティブ側にあってこの枠を使わないが、**端末の格を表す数として これが一番素直で、どの端末でも必ず読める。** isLowRamDevice はメーカーが
         * 明示的に立てる印なので、立っていれば更に絞る。非力な端末ほど効かないと、 この上限を作った意味が無い。
         *
         * 1/4 は「写真が数枚」という当たりの付け方。1枚 12.6MB として、64MB の端末で 1枚、256MB の端末で5枚。通り過ぎた写真を貯め込まない程度に小さく、少し戻った
         * ときにデコードし直さない程度には大きい、つもり。**この数字は実機で見ていない。**
         */
        private fun memoryBudgetFor(context: Context): Int {
            val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            val heapMb = manager?.memoryClass ?: 0
            val runtimeMb = (Runtime.getRuntime().maxMemory() / MB).toInt()
            // 2つの見方が食い違ったら小さい方。大きい方を信じる理由が無い。
            val base = listOf(heapMb, runtimeMb).filter { it > 0 }.minOrNull() ?: FALLBACK_HEAP_MB
            val lowRam = manager?.isLowRamDevice == true
            val share = if (lowRam) base / 8 else base / 4
            val floor = if (lowRam) LOW_RAM_FLOOR_MB else FLOOR_MB
            return share.coerceIn(floor, CEILING_MB) * MB.toInt()
        }

        private const val MB = 1024L * 1024L

        /** ActivityManager も Runtime も答えなかったとき。中位機のあたり。 */
        private const val FALLBACK_HEAP_MB = 64

        /** これを下回ると、写真1枚も持てずスクロールのたびにデコードし直しになる。 */
        private const val FLOOR_MB = 16
        private const val LOW_RAM_FLOOR_MB = 8

        /** 余裕のある端末でも、写真のために際限なく取らない。 */
        private const val CEILING_MB = 64

        /** 出入りする暗号文。置きっぱなしにはしない。 */
        const val SEALED_SUFFIX = ".sealed"

        /** 取得したオリジナル。ギャラリーに書き出すまでの置き場。 */
        const val ORIGINAL_SUFFIX = ".original"

        /** 復号の途中。名前を付け替えるまでの、まだ写真ではないファイル。 */
        const val PART_SUFFIX = ".part"
    }
}
