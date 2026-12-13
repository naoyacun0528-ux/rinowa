package blog.nextlab.echo

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import blog.nextlab.echo.core.designsystem.RinowaTheme
import blog.nextlab.echo.core.model.*
import blog.nextlab.echo.ui.chat.*

/** この試験用画面は、アカウント・履歴・通信・本物の振動を読まない。 */
class LabFixtureActivity : ComponentActivity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        @Suppress("DEPRECATION")
        window.addFlags(
            android.view.WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                android.view.WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
                android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        )
        setContent {
            RinowaTheme(darkTheme = true) {
                val rows =
                    buildChatItems(
                        listOf(
                            Message(
                                MessageId("text"),
                                UserId("fixture"),
                                MessageContent.Text(MessageText("Fixture")),
                                1_791_400_000_000L,
                                true,
                                "Fixture",
                                MessageStatus.Read,
                            ),
                            Message(
                                MessageId("call"),
                                UserId("fixture"),
                                MessageContent.Call(false, CallOutcome.Missed, 0),
                                1_791_400_010_000L,
                                true,
                                "Fixture",
                                MessageStatus.Sent,
                            ),
                            Message(
                                MessageId("incoming"),
                                UserId("peer"),
                                MessageContent.Call(false, CallOutcome.Completed, 65),
                                1_791_400_020_000L,
                                false,
                                "Peer",
                                MessageStatus.Sent,
                            ),
                        )
                    )
                Column(
                    Modifier.fillMaxSize()
                        .background(RinowaTheme.colors.background)
                        .padding(20.dp, 80.dp)
                ) {
                    Text("通信試験中", color = RinowaTheme.colors.textPrimary)
                    rows.forEach { item ->
                        MessageRow(
                            item.message,
                            item.isFirstOfGroup,
                            item.showMeta,
                            false,
                            false,
                            72f,
                            104f,
                            MessageRowCallbacks(),
                        )
                    }
                }
            }
        }
    }
}
