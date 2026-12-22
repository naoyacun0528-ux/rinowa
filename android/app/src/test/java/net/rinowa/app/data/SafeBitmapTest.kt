package net.rinowa.app.data

import org.junit.Assert.assertEquals
import org.junit.Test

class SafeBitmapTest {
    @Test
    fun ordinaryPicturesAreNotReduced() {
        assertEquals(1, SafeBitmap.sampleFor(256, 256, SafeBitmap.AVATAR))
        assertEquals(1, SafeBitmap.sampleFor(2048, 1536, SafeBitmap.PHOTO))
        assertEquals(1, SafeBitmap.sampleFor(640, 360, SafeBitmap.POSTER))
    }

    /** 描くときの上限は 100MB。1画素4バイトで、どの入口も下回る。 */
    @Test
    fun aHugePictureIsReducedToADrawableSize() {
        for (edge in listOf(SafeBitmap.AVATAR, SafeBitmap.STICKER, SafeBitmap.POSTER, SafeBitmap.PHOTO)) {
            val sample = SafeBitmap.sampleFor(14_000, 14_000, edge)
            val side = 14_000L / sample
            assert(side * side * 4 < 100L * 1024 * 1024) { "$edge → $side" }
        }
    }

    @Test
    fun impossibleSizesAreRefused() {
        assertEquals(0, SafeBitmap.sampleFor(60_000, 60_000, SafeBitmap.AVATAR))
        assertEquals(0, SafeBitmap.sampleFor(0, 10, SafeBitmap.AVATAR))
        assertEquals(0, SafeBitmap.sampleFor(-1, -1, SafeBitmap.AVATAR))
    }
}
