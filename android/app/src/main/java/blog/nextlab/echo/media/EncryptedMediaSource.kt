package blog.nextlab.echo.media

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSpec
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.channels.SeekableByteChannel

/**
 * 暗号化された動画を、先に落とさずにサーバーから読ませる。
 *
 * 経路:
 * ```
 * ExoPlayer → ここ → Tink の復号チャネル → RangeChannel → media_get.php
 * ```
 *
 * プレイヤーが位置を求め、Tink がそれを暗号化された区間に直し、範囲チャネルが `Range:` 要求に変える。**この端末の外に1フレームも出ない**し、これから映すもの
 * 以外は落とさない。2分の動画の最後の10秒に飛べば、真ん中は一度も取りに行かない。
 *
 * AES-GCM-HKDF-STREAMING を選んだのはこの性質のため。ファイル全体に認証タグが 1つだと、最初の1フレームに動画全体ぶんの費用がかかる。
 *
 * localhost にプロキシサーバーを立てて再生する方法もあるが、それは開いたポートと、 認証の話の2つ目の複製と、端末上のどのアプリからも読めるソケットを通る復号済みの
 * 流れを意味する。こちらはプロセスの中で完結する。
 */
@UnstableApi
class EncryptedMediaSource
internal constructor(
    private val sourceChannel: () -> SeekableByteChannel,
    private val key: ByteArray,
) : BaseDataSource(true) {
    constructor(
        client: MediaStoreClient,
        mediaId: String,
        sealedBytes: Long,
        key: ByteArray,
    ) : this({ client.channel(mediaId, sealedBytes) }, key)

    private var channel: SeekableByteChannel? = null
    private var uri: Uri? = null
    private var remaining: Long = 0

    override fun open(dataSpec: DataSpec): Long {
        if (channel != null) throw IOException("media_source_already_open")
        uri = dataSpec.uri
        transferInitializing(dataSpec)

        val source = sourceChannel()
        try {
            val decrypting = MediaCipher.openSeekable(source, key)
            val plaintextSize = decrypting.size()
            if (dataSpec.position !in 0..plaintextSize) throw IOException("動画の読み取り位置が不正です")
            decrypting.position(dataSpec.position)
            remaining =
                if (dataSpec.length == C.LENGTH_UNSET.toLong()) plaintextSize - dataSpec.position
                else minOf(dataSpec.length, plaintextSize - dataSpec.position)
            channel = decrypting
            transferStarted(dataSpec)
            return remaining
        } catch (error: Exception) {
            // swallow-ok: 開始に失敗したチャネルを閉じ、元のエラーを呼び出し側へ返す。
            runCatching { source.close() }
            uri = null
            throw error
        }
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        val decrypting = channel ?: throw IOException("read before open")
        if (remaining <= 0) return C.RESULT_END_OF_INPUT
        val want = minOf(length.toLong(), remaining).toInt()
        val read = decrypting.read(ByteBuffer.wrap(buffer, offset, want))
        if (read <= 0) return C.RESULT_END_OF_INPUT

        remaining -= read
        bytesTransferred(read)
        return read
    }

    override fun getUri(): Uri? = uri

    override fun close() {
        val decrypting = channel
        channel = null
        remaining = 0
        uri = null
        if (decrypting != null) {
            // swallow-ok: もう使い終わったチャネルを閉じているだけ。プレイヤー側に
            // できることは何も変わらないし、ここで投げると「動画が終わった」が
            // エラーになる。
            runCatching { decrypting.close() }
            transferEnded()
        }
    }

    /** ExoPlayer は再生ごとにソースを作るので、ファクトリにしてある。 */
    class Factory(
        private val client: MediaStoreClient,
        private val mediaId: String,
        private val sealedBytes: Long,
        private val key: ByteArray,
    ) : androidx.media3.datasource.DataSource.Factory {

        override fun createDataSource() = EncryptedMediaSource(client, mediaId, sealedBytes, key)
    }
}
