package net.rinowa.app.data

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import java.io.File

/**
 * 他人から届いた画像を開く、ただ1つの入口。
 *
 * 数KBのファイルでも、開くと何億画素にもなる画像は作れる。大きすぎる画像を描くと Android は例外を投げ、
 * アプリごと落ちる。プロフィール写真でそれをされると、一覧を開くたびに落ちる。だから先に寸法を読み、
 * 表示に要る大きさまで縮めながら開く。
 */
internal object SafeBitmap {
    const val AVATAR = 512
    const val STICKER = 1024
    const val POSTER = 1024

    /** 送る写真は長辺 2048。縮めずに開ける余裕を持たせる。 */
    const val PHOTO = 4096
    private const val MAX_SOURCE_PIXELS = 200_000_000L

    /** 長辺が [edge] に収まる、いちばん小さい縮小率（2のべき乗）。開いてはいけない大きさなら 0。 */
    fun sampleFor(width: Int, height: Int, edge: Int): Int {
        if (width <= 0 || height <= 0 || width.toLong() * height > MAX_SOURCE_PIXELS) return 0
        var sample = 1
        while (maxOf(width, height) / sample > edge) sample *= 2
        return sample
    }

    fun decode(bytes: ByteArray, edge: Int): Bitmap? =
        decode(edge) { BitmapFactory.decodeByteArray(bytes, 0, bytes.size, it) }

    fun decode(file: File, edge: Int): Bitmap? =
        decode(edge) { BitmapFactory.decodeFile(file.absolutePath, it) }

    private fun decode(edge: Int, read: (BitmapFactory.Options) -> Bitmap?): Bitmap? =
        // swallow-ok: 開けない画像は「無い」のと同じに扱う。呼び出し側は仮の絵を出す。
        runCatching {
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                read(bounds)
                val sample = sampleFor(bounds.outWidth, bounds.outHeight, edge)
                if (sample == 0) null
                else read(BitmapFactory.Options().apply { inSampleSize = sample })
            }
            .getOrNull()
}
