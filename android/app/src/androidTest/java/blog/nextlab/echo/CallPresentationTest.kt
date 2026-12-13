package blog.nextlab.echo

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.junit.Assert.*
import org.junit.Test

class CallPresentationTest {
    @Test
    fun fixtureShowsReadTextAndGroupedCall() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        org.junit.Assume.assumeTrue(context.packageName.endsWith(".debug"))
        ActivityScenario.launch<Activity>(
                Intent().setClassName(context, "blog.nextlab.echo.LabFixtureActivity")
            )
            .use { activity ->
                InstrumentationRegistry.getInstrumentation().waitForIdleSync()
                Thread.sleep(
                    600
                ) // 作り物の最初の配置。通信も個人の内容も無い。
                assertEquals(androidx.lifecycle.Lifecycle.State.RESUMED, activity.state)
                val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
                fun has(
                    node: android.view.accessibility.AccessibilityNodeInfo?,
                    text: String,
                ): Boolean {
                    // 別のウィンドウが前に出ても、隔離した試験用アプリだけを読む。
                    if (node == null || node.packageName?.toString() != context.packageName)
                        return false
                    if (node.text?.contains(text) == true) return true
                    return (0 until node.childCount).any { has(node.getChild(it), text) }
                }
                var root = automation.rootInActiveWindow
                repeat(20) {
                    if (!has(root, "Fixture")) {
                        Thread.sleep(250)
                        root = automation.rootInActiveWindow
                    }
                }
                assertNotNull(root)
                assertTrue("fixture window visible", has(root, "Fixture"))
                assertTrue("preceding read metadata visible", has(root, "既読"))
                assertTrue("call visible", has(root, "応答なし"))
                assertTrue("incoming call visible", has(root, "通話時間"))
                val bitmap = automation.takeScreenshot()
                assertNotNull(bitmap)
                File(context.getExternalFilesDir(null), "call-fixture.png").outputStream().use {
                    bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
                }
                bitmap.recycle()
            }
    }
}
