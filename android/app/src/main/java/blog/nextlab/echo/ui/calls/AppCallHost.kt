package blog.nextlab.echo.ui.calls

import android.app.Activity
import android.media.projection.MediaProjectionManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import blog.nextlab.echo.R
import blog.nextlab.echo.calls.*
import blog.nextlab.echo.core.model.Conversation
import blog.nextlab.echo.core.model.ConversationId
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.data.RinowaServices
import blog.nextlab.echo.ui.LocalCalls
import blog.nextlab.echo.ui.chat.rememberCallPermissions
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** 画面遷移の外で、着信・応答・通話を1か所だけ表示する。 */
@Composable
internal fun AppCallHost(services: RinowaServices, me: UserId, conversations: List<Conversation>) {
    val controller = LocalCalls.current ?: return
    val signaling = services.calls ?: return
    val context = LocalContext.current
    val permissions = rememberCallPermissions()
    var shareCall by remember { mutableStateOf<CallId?>(null) }
    val projection =
        rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result
            ->
            val expected = shareCall
            shareCall = null
            if (result.resultCode == Activity.RESULT_OK && result.data != null && expected != null)
                controller.startScreenShare(result.data!!, expected)
        }
    fun share() {
        if (controller.screenSharing) {
            controller.stopScreenShare()
            return
        }
        if (!controller.canShareScreen || shareCall != null || controller.sharePending) return
        shareCall = controller.active?.id
        projection.launch(
            context.getSystemService(MediaProjectionManager::class.java).createScreenCaptureIntent()
        )
    }
    fun camera() {
        val expected = controller.active?.id ?: return
        if (controller.cameraOn) controller.toggleCamera()
        else
            permissions.then(
                CallKind.Video,
                onDenied = { controller.reportFailure("ビデオに切り替えるにはカメラの許可が必要です") },
            ) {
                if (controller.active?.id == expected) controller.toggleCamera()
            }
    }
    val rings = remember(me) { mutableStateMapOf<String, CallRecord?>() }
    val watchScope = rememberCoroutineScope()
    val watchJobs =
        remember(signaling, me) { mutableMapOf<ConversationId, kotlinx.coroutines.Job>() }
    val watched =
        conversations.filter { !it.isGroup && it.acceptedByMe }.map { it.id }.sortedBy { it.value }
    LaunchedEffect(signaling, me, watched) {
        watchJobs.keys
            .filter { it !in watched }
            .forEach {
                watchJobs.remove(it)?.cancel()
                rings.remove(it.value)
            }
        watched
            .filter { it !in watchJobs }
            .forEach { id ->
                watchJobs[id] = watchScope.launch {
                    signaling
                        .observeIncoming(
                            id,
                            me,
                            onError = { controller.reportFailure("着信を確認できません。接続をお確かめください") },
                        )
                        .collect { rings[id.value] = it }
                }
            }
    }
    DisposableEffect(signaling, me) {
        onDispose { watchJobs.values.forEach { it.cancel() } }
    }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(rings.values.toList()) {
        while (rings.values.any { it != null }) {
            now = System.currentTimeMillis()
            delay(1000)
        }
    }
    val incoming =
        rings.values
            .filterNotNull()
            .filter { now - it.startedAtMs < CallSignaling.RINGING_WINDOW_MS }
            .maxByOrNull { it.startedAtMs }
    fun answer(record: CallRecord) {
        permissions.then(
            record.kind,
            onDenied = { controller.reportFailure("応答するにはマイクの許可が必要です") },
        ) {
            controller.accept(record)
        }
    }
    val currentAnswer by rememberUpdatedState<(CallRecord) -> Unit>(::answer)
    // 通知からの応答も、トークの読み込みや遷移完了を待たない。
    LaunchedEffect(controller, signaling) {
        // 要求を消費しても購読自体を再起動しない。取得中の自己キャンセルを防ぐ。
        PendingCall.answerRequest.collect { request ->
            if (request != null) {
                val record =
                    withTimeoutOrNull(10_000L) {
                        signaling.fetchCall(
                            ConversationId(request.conversationId),
                            CallId(request.callId),
                        )
                    }
                PendingCall.consume(request)
                if (record?.state == CallState.Ringing) currentAnswer(record)
                else controller.reportFailure("この着信はすでに終了しています")
            }
        }
    }
    var previousIncoming by remember { mutableStateOf<CallId?>(null) }
    LaunchedEffect(controller.active, incoming) {
        if (controller.active != null || (incoming == null && previousIncoming != null))
            IncomingCallService.stop(context)
        previousIncoming = incoming?.id
    }
    val record = controller.active ?: incoming
    val name =
        conversations.firstOrNull { it.id == record?.conversationId }?.title
            ?: controller.peerLabel.ifBlank { "着信" }
    // 戻るキーで着信や接続中の画面だけを消さない。終了は明示的なボタンから。
    BackHandler(enabled = controller.active != null || controller.placing || incoming != null) {}
    CallOverlay(
        controller,
        name,
        incoming,
        answerPending = permissions.busy,
        onRequestScreenShare = ::share,
        onRequestCamera = ::camera,
        onRequestMicrophone = { incoming?.let(::answer) },
    )
    if (
        incoming == null &&
            controller.active == null &&
            !controller.placing &&
            controller.failure != null
    ) {
        blog.nextlab.echo.core.designsystem.RinowaConfirmDialog(
            title = stringResource(R.string.call_title),
            message = controller.failure.orEmpty(),
            confirmLabel = stringResource(R.string.action_close),
            cancelLabel = stringResource(R.string.action_close),
            onConfirm = controller::dismissFailure,
            onDismiss = controller::dismissFailure,
        )
    }
}
