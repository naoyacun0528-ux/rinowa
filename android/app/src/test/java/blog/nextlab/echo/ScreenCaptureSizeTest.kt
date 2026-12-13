package blog.nextlab.echo

import blog.nextlab.echo.calls.screenCaptureSize
import org.junit.Assert.assertEquals
import org.junit.Test

class ScreenCaptureSizeTest {
    @Test
    fun `portrait and landscape preserve aspect ratio within encoder ceiling`() {
        assertEquals(720 to 1280, screenCaptureSize(1080, 1920))
        assertEquals(1280 to 720, screenCaptureSize(1920, 1080))
        assertEquals(640 to 480, screenCaptureSize(640, 480))
        assertEquals(576 to 1280, screenCaptureSize(1080, 2400))
    }

    @Test
    fun `invalid source dimensions are rejected before capture`() {
        listOf(0 to 100, 100 to 0, -1 to 100, 100 to -1).forEach { (width, height) ->
            org.junit.Assert.assertThrows(IllegalArgumentException::class.java) {
                screenCaptureSize(width, height)
            }
        }
    }
}
