package net.rinowa.app.calls

import android.content.Context
import android.content.Intent
import android.media.AudioManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import net.rinowa.app.bestEffort
import net.rinowa.app.core.model.CallOutcome
import net.rinowa.app.core.model.ConversationId
import net.rinowa.app.core.model.MessageContent
import net.rinowa.app.core.model.UserId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout

/**
 * 通話1件の状態機械。[WebRtcSession] と [CallSignaling] を歩調を合わせて動かす。 画面は [state] を読んでボタンを押すだけで、SDP のことは知らない。
 *
 * offer を作るのは常に発信側。両方が offer を出すと衝突（glare）して、追加の仕組み なしには復帰できない。着信側のマイクは応答するまで開けない（拒否した通話が
 * すでに音を拾っていたことになるため）。
 */
class CallController(
    private val context: Context,
    private val signaling: CallSignaling,
    private val scope: CoroutineScope,
    private val me: UserId,
    /** 相手の端末を鳴らす。push の無いビルドでは null。 */
    private val push: (suspend (ConversationId, CallId, CallKind) -> Unit)? = null,
    /**
     * スレッドに残す1行。第2引数は**読めるべき全員**。
     *
     * ここを渡し忘れていた。既定は「送信者だけ」なので、通話の記録は発信した端末に しか復号できない形で暗号化され、相手の画面には最初から出なかった。書き込みは
     * 成功しているので、どこにも失敗が出ない。
     */
    private val recordCall: ((ConversationId, List<UserId>, MessageContent.Call) -> Unit)? = null,
    /**
     * signaling ドキュメントに書く値を封をする。
     *
     * WebRTC は通話相手を SDP の DTLS フィンガープリントで判断する。これを平文で Firestore に置くと、書き換えられる者は自分のフィンガープリントを入れて中継でき、
     * 両端は「正しく暗号化された通話」を攻撃者と結ぶ。ICE 候補も両端の IP アドレス そのもの。どちらも会話の鍵で封をする。封ができなければ通話を失敗させる。
     */
    private val seal: suspend (ConversationId, List<UserId>, String) -> String?,
    private val open: suspend (ConversationId, UserId, String) -> String?,
) {

    var state by mutableStateOf<CallState?>(null)
        private set

    var active by mutableStateOf<CallRecord?>(null)
        private set

    /**
     * 発信のボタンを押してから、通話が server に出来上がるまで。
     *
     * [active] に値が入るのは [CallSignaling.place] の書き込みが server に届いてから。
     * オフラインだとその書き込みは回線が戻るまで返らないので、その間このコントローラは 何も持っていない。押した人の画面は何も変わらず、二重発信のガードも素通りする。
     * だから押した瞬間に立つ印が別に要る。画面もガードも、まずこれを見る。
     */
    var placing by mutableStateOf(false)
        private set

    /** 発信中の通話の種別。[active] が入るまで、画面はこれで音声かビデオかを決める。 */
    var placingKind by mutableStateOf<CallKind?>(null)
        private set

    var muted by mutableStateOf(false)
        private set

    var speakerOn by mutableStateOf(false)
        private set

    /**
     * ICE の一覧が STUN だけで返ってきたら false。
     *
     * その構成は同じ回線の2台では動き、別のキャリア同士では失敗する。黙っていると アプリが壊れているように見えるので表に出す。
     */
    var relayAvailable by mutableStateOf(true)
        private set

    /** 相手のカメラ映像。音声通話では null。 */
    var remoteVideo by mutableStateOf<org.webrtc.VideoTrack?>(null)
        private set

    /** 自分のカメラ映像（自画面用）。 */
    var localVideo by mutableStateOf<org.webrtc.VideoTrack?>(null)
        private set

    var cameraOn by mutableStateOf(false)
        private set

    var screenSharing by mutableStateOf(false)
        private set

    var sharePending by mutableStateOf(false)
        private set

    var peerScreenSharing by mutableStateOf(false)
        private set

    private var restoreCameraAfterSharing = false
    private var shareGeneration = 0L
    val canShareScreen: Boolean
        get() = state == CallState.Active && session?.canShareScreen == true

    var usingFrontCamera by mutableStateOf(true)
        private set

    /** 相手のカメラが入っているか。初期値 true（まだ何も言っていない状態を「切った」と描かない）。 */
    var peerCameraOn by mutableStateOf(true)
        private set

    /**
     * 通話中の通知に出す相手の名前。
     *
     * このコントローラは画面より上で保持されるので、会話を離れても通話が続く代わりに 誰との会話かを知らない。UI が入れる。入らなくても通知は出る（名前が無いだけ）。
     */
    var peerLabel: String = ""

    /** 描画側がデコーダと共有する GL コンテキスト。 */
    val eglBase: org.webrtc.EglBase?
        get() = session?.eglBase

    /** この端末がハードウェアで扱える映像コーデック。集めているだけで、まだ何もしない。 */
    var videoCodecs by mutableStateOf<List<String>>(emptyList())
        private set

    /** 失敗の内容をそのまま。黙って失敗すると、失敗した本人にも報告できない。 */
    var failure by mutableStateOf<String?>(null)
        private set

    private var ringTimeout: Job? = null
    private var peerGoneGrace: Job? = null

    /** 発信の続き（マイクを開き offer を作る所）。取り消しはこれを止める。 */
    private var placeJob: Job? = null
    private var acceptJob: Job? = null
    private var attempt = 0L
    private var connectionTimeout: Job? = null

    /**
     * 進行中の place の書き込み。発信の続きとは別の Job にしてある。
     *
     * 取り消されたら続きは止めたいが、書き込みそのものは止められない。オフラインの間に 積まれた書き込みは回線が戻れば成立するので、忘れてしまうと、こちらが誰も乗って
     * いない通話で相手の端末だけが鳴る。結果だけは最後まで見届ける。
     */
    private var placement: Deferred<Result<CallId>>? = null
    private var placingConversation: ConversationId? = null

    private var session: WebRtcSession? = null
    private var watchers = mutableListOf<Job>()
    private var peer: UserId? = null

    /** すでに開いて WebRTC に渡した暗号文。 */
    private val appliedCandidates = mutableSetOf<String>()

    // -----------------------------------------------------------------------------------

    fun place(conversationId: ConversationId, peerId: UserId, kind: CallKind = CallKind.Audio) {
        if (active != null || placing) return
        peer = peerId
        failure = null
        // launch の中ではなくここで立てる。中で立てると、印が立つのは server の応答が
        // 返ってからで、それまでの間はガードが無いのと同じ（それが二重発信の正体）。
        placing = true
        placingKind = kind
        state = CallState.Ringing
        peerCameraOn = kind == CallKind.Video

        val writing = scope.async { signaling.place(conversationId, me, kind) }
        placement = writing
        placingConversation = conversationId

        placeJob = scope.launch {
            try {
                val callId =
                    writing.await().getOrElse {
                        fail("発信できませんでした: ${it.message.orEmpty()}")
                        return@launch
                    }
                active =
                    CallRecord(
                        id = callId,
                        conversationId = conversationId,
                        callerId = me,
                        kind = kind,
                        state = CallState.Ringing,
                        startedAtMs = System.currentTimeMillis(),
                    )
                val record = active!!
                attempt++
                watchState(conversationId, callId)
                ringTimeout = scope.launch {
                    kotlinx.coroutines.delay(RING_TIMEOUT_MS)
                    if (active?.id == callId && state == CallState.Ringing) {
                        failure = "応答がありませんでした"
                        pendingOutcome = CallOutcome.Missed
                        scope.launch {
                            signaling.setState(
                                conversationId,
                                callId,
                                CallState.Ended,
                                CallEndReason.Missed,
                            )
                            signaling.clearSignals(conversationId, callId, me)
                        }
                        teardown()
                    }
                }
                // 接続を組む前に鳴らす。候補を集めている間に相手が鳴っていてほしい。
                push?.invoke(conversationId, callId, kind)

                if (!openSession(record)) return@launch

                val offer = runCatching {
                    session!!.createOffer()
                }
                    .getOrElse {
                        fail("接続の準備に失敗: ${it.message.orEmpty()}")
                        return@launch
                    }
                val sealedOffer =
                    sealFor(conversationId, peerId, offer)
                        ?: run {
                            fail("通話を暗号化できませんでした")
                            return@launch
                        }
                if (active?.id != callId) return@launch
                signaling
                    .putDescription(conversationId, callId, me, "offer", sealedOffer)
                    .getOrThrow()
                watchSignals(conversationId, callId, peerId)
            } catch (e: CancellationException) {
                throw e
            } catch (error: Exception) {
                net.rinowa.app.crypto.CryptoProblems.record("calls/controller", error)

                if (placement === writing) fail("通話の準備に失敗しました。もう一度お試しください")
            } finally {
                // 立てた印は必ず降ろす。繋がっても、失敗しても、途中で取り消されても。
                clearPlacing(writing)
            }
        }
    }

    fun accept(record: CallRecord) {
        // 発信の応答待ちの最中でも通らせない。通すと openSession が2回走り、
        // 1本目が close() されずに残る＝マイクが開いたままになる。
        if (
            active != null ||
                placing ||
                record.state != CallState.Ringing ||
                !record.isIncomingFor(me)
        )
            return
        peer = record.callerId
        failure = null
        active = record
        peerCameraOn = record.kind == CallKind.Video
        state = CallState.Connecting
        attempt++
        IncomingCallService.stop(context)
        // 相手の終了を、TURN 取得・権限・音声初期化より先に監視する。
        watchState(record.conversationId, record.id)
        acceptJob = scope.launch {
            var claimed = false
            try {
                withTimeout(RING_TIMEOUT_MS) {
                    signaling.answer(record, me).getOrThrow()
                    claimed = true
                    startConnectionTimeout(record)
                    if (!openSession(record)) return@withTimeout
                    watchSignals(record.conversationId, record.id, record.callerId)
                }
            } catch (_: TimeoutCancellationException) {
                if (active?.id == record.id) {
                    if (claimed) fail("通話を接続できませんでした")
                    else {
                        failure = "着信を確認できません。接続をお確かめください"
                        teardown()
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (error: Exception) {
                net.rinowa.app.crypto.CryptoProblems.record("calls/controller", error)

                if (active?.id == record.id) {
                    if (claimed) fail("通話の接続処理に失敗しました")
                    else {
                        failure = "この着信は終了したか、別の端末で応答されました"
                        teardown()
                    }
                }
            }
        }
    }

    fun decline(record: CallRecord) {
        scope.launch {
            signaling.setState(
                record.conversationId,
                record.id,
                CallState.Ended,
                CallEndReason.Declined,
            )
        }
    }

    fun hangUp(reason: CallEndReason = CallEndReason.Hangup) {
        // 応答待ちの間に押された。ここを先に止めないと、赤いボタンを押したあとで
        // 通話が組み上がる（この区間の hangUp は今まで本当に何もしていなかった）。
        if (placing) cancelPlacing(reason)

        val record = active
        if (record == null) {
            // 通話が出来上がる前に取り消した。server に伝える分は cancelPlacing が
            // 引き受けたので、ここは画面と音声を戻すだけ。何も起きていなければ触らない。
            if (state != null) teardown()
            return
        }
        // 誰も出ないうちに切ったものは「通話した」ではない。
        pendingOutcome = if (connectedAtMs != null) CallOutcome.Completed else CallOutcome.Missed
        scope.launch {
            signaling.setState(record.conversationId, record.id, CallState.Ended, reason)
            signaling.clearSignals(record.conversationId, record.id, me)
        }
        teardown()
    }

    fun toggleMute() {
        muted = !muted
        session?.setMicrophoneEnabled(!muted)
        // 小窓のボタンにも今の状態を出すため。
        CallPresence.publish(muted = muted, cameraOn = cameraOn)
    }

    fun toggleCamera() {
        if (screenSharing || sharePending || state != CallState.Active) return
        val current = session ?: return
        if (!cameraOn && !OngoingCallService.cameraType(true)) {
            failure = "カメラを開始できませんでした。もう一度お試しください"
            return
        }
        if (!cameraOn && current.localVideo == null) {
            if (!current.canShareScreen || !current.startVideo()) {
                failure = "カメラを開始できませんでした。相手も最新版か確認してください"
                return
            }
            localVideo = current.localVideo
            usingFrontCamera = current.usingFrontCamera
            cameraOn = true
        } else {
            cameraOn = !cameraOn
            current.setCameraEnabled(cameraOn)
        }
        if (!cameraOn) OngoingCallService.cameraType(false)
        publishVideoState()
    }

    /**
     * カメラを前後で入れ替える。
     *
     * 切り替えの結果は、呼んだ直後には出ていない。カメラを閉じて開き直すまでの数百ミリ秒は まだ前のカメラのままなので、そこで読んだ値を画面に出すと「前／後」の文字も自画面の
     * 鏡像も切り替わらないまま残る（実際そうなっていた）。届いた値だけを信じる。
     */
    fun switchCamera() {
        if (screenSharing || sharePending) return
        val current = session ?: return
        current.switchCamera { result ->
            // 結果はカメラのスレッドで届く。Compose の状態はメインスレッドのものなので移す。
            scope.launch(Dispatchers.Main) {
                result
                    .onSuccess { if (session === current) usingFrontCamera = it }
                    // 押したのに何も変わらないのは、故障と見分けがつかない。
                    .onFailure { if (session === current) failure = "カメラを切り替えられませんでした" }
            }
        }
    }

    fun toggleSpeaker() {
        speakerOn = !speakerOn
        audioManager().isSpeakerphoneOn = speakerOn
    }

    /** この結果は、システムの許可画面を開いた通話に結び付いている。 */
    fun startScreenShare(consent: Intent, expectedCall: CallId) {
        val current = session ?: return
        if (active?.id != expectedCall || !canShareScreen || screenSharing || sharePending) return
        sharePending = true
        val generation = ++shareGeneration
        restoreCameraAfterSharing = cameraOn
        ScreenShareService.start(
            context,
            consent,
            ready = { token ->
                if (
                    session !== current ||
                        active?.id != expectedCall ||
                        generation != shareGeneration
                )
                    ScreenShareService.stop(context)
                else {
                    val started =
                        current.startScreenShare(token) {
                            scope.launch(Dispatchers.Main) {
                                if (session === current && generation == shareGeneration)
                                    stopScreenShare()
                            }
                        }
                    sharePending = false
                    screenSharing = started
                    localVideo = current.localVideo
                    if (started) publishVideoState()
                    else {
                        failure = "画面共有を開始できませんでした。相手も最新版か確認してください"
                        ScreenShareService.stop(context)
                    }
                }
            },
            stopped = {
                if (session === current && generation == shareGeneration) stopScreenShare()
            },
            failed = {
                if (session === current && generation == shareGeneration) {
                    sharePending = false
                    failure = "画面共有を開始できませんでした"
                }
            },
        )
    }

    fun stopScreenShare() {
        if (!screenSharing && !sharePending) return
        screenSharing = false
        sharePending = false
        ++shareGeneration
        session?.stopScreenShare(restoreCameraAfterSharing)
        localVideo = session?.localVideo
        cameraOn = restoreCameraAfterSharing && localVideo != null
        ScreenShareService.stop(context)
        publishVideoState()
    }

    private fun publishVideoState() {
        val record = active ?: return
        val visible = screenSharing || cameraOn
        CallPresence.videoActive = cameraOn || peerCameraOn || screenSharing || peerScreenSharing
        CallPresence.publish(muted = muted, cameraOn = visible)
        scope.launch {
            signaling
                .putCameraState(record.conversationId, record.id, me, visible, screenSharing)
                .onFailure { failure = "映像の状態を相手に伝えられませんでした" }
        }
    }

    // -----------------------------------------------------------------------------------

    /**
     * 応答待ちの発信を取り消す。
     *
     * 続き（マイクを開き offer を作る所）は止められる。止めた先の後始末は [hangUp] が teardown でやる。止められないのは place
     * の書き込みそのもので、オフラインの間に 積まれたものは回線が戻れば成立してしまう。だから通話が出来上がったかどうかだけは
     * 見届けて、出来ていたら終わらせる。放っておくと、取り消したはずの発信で 相手の端末だけが鳴る。
     */
    private fun cancelPlacing(reason: CallEndReason) {
        val pending = placement
        val conversationId = placingConversation
        // すでに通話がある＝終わらせるのは呼び出し元の仕事。ここで二重に書かない。
        val hasCall = active != null
        clearPlacing(pending)
        placeJob?.cancel()
        placeJob = null

        if (hasCall || pending == null || conversationId == null) return
        scope.launch {
            // 書き込みが失敗していたなら終わらせる通話も無い。取り消した人に
            // 「発信できませんでした」と言っても、もう取り消したあと。
            val callId = pending.await().getOrNull() ?: return@launch
            signaling.setState(conversationId, callId, CallState.Ended, reason)
            signaling.clearSignals(conversationId, callId, me)
        }
    }

    /**
     * 発信中の印を降ろす。
     *
     * [expected] が今の発信でなければ何もしない。取り消された発信の後始末は、押した人が すでに次を発信したあとに走ることがあり、そのとき降ろすと今度は新しい発信が 見えなくなる。
     */
    private fun clearPlacing(expected: Deferred<Result<CallId>>?) {
        if (expected != null && placement !== expected) return
        placing = false
        placingKind = null
        placement = null
        placingConversation = null
    }

    private suspend fun openSession(record: CallRecord): Boolean {
        val expectedAttempt = attempt
        fun isCurrent() = attempt == expectedAttempt && active?.id == record.id
        // 埋め込まず取りに行く。TURN の資格情報は期限切れになるし、提供元も変わる。
        // ここで失敗しても発信は止めず STUN に落とす。
        val initialLease = IceServers.lease()
        val servers = initialLease.servers
        if (!isCurrent()) return false

        // 中継が無いと別回線同士の通話は繋がらない。「アプリが壊れている」と
        // 「中継がまだ用意できていない」の違いは表示する価値がある。
        relayAvailable = IceServers.hasRelay(servers)

        val created =
            WebRtcSession(
                context = context,
                iceServers = servers,
                onLocalCandidate = { candidate ->
                    scope.launch(Dispatchers.Main) {
                        if (!isCurrent()) return@launch
                        // 候補はこの端末のアドレスそのもの。封をしないと、通話のたびに
                        // 二人の居場所をサーバーに教えることになる。
                        val peer = peer ?: return@launch
                        val sealed =
                            sealFor(record.conversationId, peer, candidate.sdp) ?: return@launch
                        if (!isCurrent()) return@launch
                        signaling.addCandidate(
                            record.conversationId,
                            record.id,
                            me,
                            sealed,
                            candidate.sdpMid.orEmpty(),
                            candidate.sdpMLineIndex,
                        )
                    }
                },
                onConnected = {
                    scope.launch(Dispatchers.Main) {
                        if (!isCurrent()) return@launch
                        connectionTimeout?.cancel()
                        connectionTimeout = null
                        ringTimeout?.cancel()
                        ringTimeout = null
                        // 回線切り替えから復帰した。切断ではなかった。
                        peerGoneGrace?.cancel()
                        peerGoneGrace = null
                        state = CallState.Active
                        // 最初の1回だけ。再接続は同じ会話なので、測り直すと短く出る。
                        if (connectedAtMs == null) connectedAtMs = System.currentTimeMillis()
                        scope.launch {
                            signaling.setState(record.conversationId, record.id, CallState.Active)
                        }
                    }
                },
                onRemoteVideo = { track ->
                    scope.launch(Dispatchers.Main) { if (isCurrent()) remoteVideo = track }
                },
                onPeerGone = { settled ->
                    scope.launch(Dispatchers.Main) {
                        if (!isCurrent()) return@launch
                        if (settled) {
                            endBecausePeerLeft()
                        } else {
                            // DISCONNECTED は Wi-Fi からモバイルへ切り替わったときにも起きて、
                            // 数秒で戻る。すぐ終わらせると直るはずの通話を切ってしまうので待つ。
                            peerGoneGrace?.cancel()
                            peerGoneGrace = scope.launch {
                                kotlinx.coroutines.delay(PEER_GONE_GRACE_MS)
                                if (isCurrent()) endBecausePeerLeft()
                            }
                        }
                    }
                },
                onClosed = { failed ->
                    scope.launch(Dispatchers.Main) {
                        if (!isCurrent()) return@launch
                        if (failed) {
                            // 「失敗した」ではなく3通りのどれか。中継候補が出たかどうかで
                            // 「中継に届かない」「中継はあるが相手側に無い」「両方あるのに繋がらない」が
                            // 分かれ、直し方も別。
                            val detail = session?.diagnosis().orEmpty()
                            val cause =
                                when {
                                    session?.sawRelay != true -> "中継サーバーに繋がりませんでした"
                                    else -> "中継はあったのに経路が成立しませんでした"
                                }
                            fail("$cause — $detail")
                        } else {
                            teardown()
                        }
                    }
                },
            )
        session = created

        if (!created.start()) {
            fail("音声の初期化に失敗しました")
            return false
        }
        watchers += scope.launch {
            renewIceWhileCurrent(
                session = created,
                record = record,
                me = me,
                initial = initialLease,
                signaling = signaling,
                peer = { peer },
                seal = { conversation, to, value -> sealFor(conversation, to, value) },
                isCurrent = ::isCurrent,
            )
        }
        videoCodecs = created.supportedVideoCodecs()

        // 音声通話でも映像の枠は用意する。ただしカメラの許可は求めず、開きもしない。
        peerCameraOn = record.kind == CallKind.Video
        if (active?.kind == CallKind.Video) {
            if (created.startVideo(front = true)) {
                localVideo = created.localVideo
                cameraOn = true
                usingFrontCamera = created.usingFrontCamera
                active?.let { r ->
                    scope.launch { signaling.putCameraState(r.conversationId, r.id, me, true) }
                }
            } else {
                // カメラが使えない。話したい二人は話したいままなので音声で続ける。
                failure = "カメラを開けませんでした。音声のみで続けます"
            }
        }
        scope.launch {
            signaling.putCameraState(record.conversationId, record.id, me, cameraOn).onFailure {
                failure = "映像の状態を相手に伝えられませんでした"
            }
        }

        // ビデオ通話はスピーカー、音声通話は受話口。
        audioManager().mode = AudioManager.MODE_IN_COMMUNICATION
        speakerOn = active?.kind == CallKind.Video
        audioManager().isSpeakerphoneOn = speakerOn

        // onConnected ではなくここから。ICE 交渉中の数秒こそ、他のアプリに切り替えられ、
        // Android にプロセスを殺されやすい時間帯。
        CallPresence.videoActive = active?.kind == CallKind.Video
        CallPresence.hangUp = { hangUp() }
        CallPresence.toggleMute = { toggleMute() }
        CallPresence.toggleCamera = { toggleCamera() }
        CallPresence.publish(muted = muted, cameraOn = cameraOn)

        active?.let { record ->
            OngoingCallService.start(
                context = context,
                peerName = peerLabel.ifBlank { "通話中" },
                conversationId = record.conversationId.value,
                isVideo = record.kind == CallKind.Video,
                startedAt = System.currentTimeMillis(),
            )
        }
        return true
    }

    /** 1つ封をする。できなければ null を返し、呼び出し側が通話を失敗させる（平文では送らない）。 */
    private suspend fun sealFor(
        conversationId: ConversationId,
        peerId: UserId,
        value: String,
    ): String? {
        return seal(conversationId, listOf(me, peerId), value)
    }

    /**
     * 1つ開く。開けなければ null。
     *
     * SDP や candidate の頭で始まる値は封をされていない＝この変更より前のビルドから来たもの。 使わずに拒否する（使えば、防ぎたかった場合を許すことになる）。
     */
    private suspend fun openFrom(
        conversationId: ConversationId,
        peerId: UserId,
        value: String,
    ): String? {
        if (value.startsWith("v=0") || value.startsWith("candidate:")) {
            android.util.Log.w("Rinowa/calls", "refusing an unsealed signal")
            return null
        }
        return open(conversationId, peerId, value)
    }

    private fun watchSignals(conversationId: ConversationId, callId: CallId, peerId: UserId) {
        val expectedAttempt = attempt
        fun isCurrent() = attempt == expectedAttempt && active?.id == callId
        watchers += scope.launch {
            try {
                signaling.observePeerSignal(conversationId, callId, peerId).collect { signal ->
                    if (!isCurrent()) return@collect
                    val current = session ?: return@collect
                    signal ?: return@collect

                    if (
                        signal.sdp != null && signal.sdpType != null && appliedRemote != signal.sdp
                    ) {
                        val opened =
                            openFrom(conversationId, peerId, signal.sdp)
                                ?: run {
                                    if (isCurrent()) fail("通話の暗号を解けませんでした")
                                    return@collect
                                }
                        if (!isCurrent()) return@collect
                        appliedRemote = signal.sdp
                        // 発信側の ICE のやり直しで、受けた側の中継の認証情報も新しくする。
                        if (signal.sdpType == "offer" && state == CallState.Active) {
                            val lease = IceServers.lease()
                            if (!isCurrent()) return@collect
                            current.updateIceServers(lease.servers)
                        }
                        current.setRemoteDescription(signal.sdpType, opened)
                        // offer を受け取った側が answer を返す。発信側はこの時点で送るものが無い。
                        if (signal.sdpType == "offer") {
                            val answer = runCatching {
                                current.createAnswer()
                            }
                                .getOrElse {
                                    if (isCurrent()) fail("応答の生成に失敗しました")
                                    return@collect
                                }
                            if (!isCurrent()) return@collect
                            val sealedAnswer =
                                sealFor(conversationId, peerId, answer)
                                    ?: run {
                                        if (isCurrent()) fail("通話を暗号化できませんでした")
                                        return@collect
                                    }
                            if (!isCurrent()) return@collect
                            putAnswerWhileCurrent(
                                signaling,
                                conversationId,
                                callId,
                                me,
                                sealedAnswer,
                                connected = { connectedAtMs != null },
                                isCurrent = ::isCurrent,
                            )
                        }
                    }
                    signal.cameraOn?.let { peerCameraOn = it }
                    peerScreenSharing = signal.screenSharing
                    CallPresence.videoActive =
                        cameraOn || peerCameraOn || screenSharing || peerScreenSharing
                    signal.candidates.forEach { candidate ->
                        // 配列は相手がアドレスを見つけるたびに伸び、そのたびに全件が再配信される。
                        // 弾かないと同じものを何度も復号することになり、Megolm 的にも再生扱いになる。
                        if (!appliedCandidates.add(candidate.candidate)) return@forEach

                        val opened =
                            openFrom(conversationId, peerId, candidate.candidate)
                                // 開けない候補は捨てるだけ（数が多く、1つ通れば足りる）。offer は
                                // 通らないと困るので、そちらは失敗として扱う。
                                ?: return@forEach
                        if (!isCurrent()) return@forEach
                        current.addRemoteCandidate(candidate.copy(candidate = opened))
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (error: Exception) {
                net.rinowa.app.crypto.CryptoProblems.record("calls/controller", error)
                if (isCurrent()) fail("通話の接続処理に失敗しました")
            }
        }
    }

    private fun watchState(conversationId: ConversationId, callId: CallId) {
        watchers += scope.launch {
            signaling.observe(conversationId, callId).catch { error ->
                if (error is CancellationException) throw error
                net.rinowa.app.crypto.CryptoProblems.record("call/state-watch", error)
                if (active?.id == callId) fail("通話の状態を確認できませんでした")
            }.collect { record ->
                record ?: return@collect
                // 片付けたあとに配信が1件届くことがある（リスナーは止めても、飛んでいる途中のもの）。
                // 弾かないと active が書き戻されて、終わった通話の画面が復活する。
                if (active?.id != callId) return@collect
                active = record
                when (record.state) {
                    CallState.Connecting ->
                        if (state == CallState.Ringing) {
                            // 相手が出た。この先の問題は接続の問題であって不在ではないので、
                            // 応答なしのタイマーはここで止める。
                            ringTimeout?.cancel()
                            ringTimeout = null
                            state = CallState.Connecting
                            active?.let(::startConnectionTimeout)
                        }
                    CallState.Ended -> {
                        if (record.endReason == CallEndReason.Declined) failure = "相手が応答しませんでした"
                        pendingOutcome = outcomeOf(record.endReason, connected = connectedAtMs != null)
                        teardown()
                        // 自分の分は自分しか消せない。接続先のアドレスなので、終わった通話に残さない。
                        scope.launch { signaling.clearSignals(conversationId, callId, me) }
                    }
                    else -> Unit
                }
            }
        }
    }

    private var appliedRemote: String? = null

    /**
     * 音が流れ始めた時刻。流れなければ null。
     *
     * 発信した時刻ではない。呼び出し時間を含めると、相手が電話を探していた時間まで 通話時間になる。
     */
    private var connectedAtMs: Long? = null

    /** スレッドに残す結果。通話が終わった時点で決まる。 */
    private var pendingOutcome: CallOutcome? = null

    /** 発信側の応答待ちは35秒。着信サービス30秒とは配送・起動の猶予分を分けている。 */
    private val RING_TIMEOUT_MS = 35_000L

    /** Wi-Fi とモバイルの切り替えに耐え、かつ固まって見えない長さ。 */
    private val PEER_GONE_GRACE_MS = 6_000L

    private fun startConnectionTimeout(record: CallRecord) {
        if (connectionTimeout != null) return
        connectionTimeout = scope.launch {
            kotlinx.coroutines.delay(RING_TIMEOUT_MS)
            if (active?.id == record.id && state != CallState.Active) fail("通話を接続できませんでした")
        }
    }

    /**
     * 相手がいなくなった（切り方は問わない）。
     *
     * signaling 側でも終了にする。アプリが殺されるなどして切断が届かなかった通話が、 あとで開いた人にはずっと通話中に見えてしまうため。
     */
    private fun endBecausePeerLeft() {
        if (active == null) return
        pendingOutcome = if (connectedAtMs != null) CallOutcome.Completed else CallOutcome.Failed
        val record = active
        if (record != null) {
            scope.launch {
                signaling.setState(
                    record.conversationId,
                    record.id,
                    CallState.Ended,
                    CallEndReason.Hangup,
                )
                signaling.clearSignals(record.conversationId, record.id, me)
            }
        }
        teardown()
    }

    private fun fail(message: String) {
        // teardown より先に読む。診断はセッションの中にあり、teardown で捨てられる。
        failure = message
        pendingOutcome = if (connectedAtMs != null) CallOutcome.Completed else CallOutcome.Failed
        val record = active
        if (record != null) {
            scope.launch {
                signaling.setState(
                    record.conversationId,
                    record.id,
                    CallState.Ended,
                    CallEndReason.Failed,
                )
                signaling.clearSignals(record.conversationId, record.id, me)
            }
        }
        teardown()
    }

    private fun teardown() {
        // close() の非同期コールバックが、次の通話を片付けないよう先に無効化する。
        attempt++
        acceptJob?.cancel()
        acceptJob = null
        connectionTimeout?.cancel()
        connectionTimeout = null
        // 通話の終わり方は全部ここを通る。だからサービスの停止も記録の書き込みも
        // 1箇所で済む。終わったのに通知が残ると「マイクがまだ開いている」と言うことになる。
        leaveRecordInThread()

        OngoingCallService.stop(context)
        ScreenShareService.stop(context)
        CallPresence.clear()

        ringTimeout?.cancel()
        ringTimeout = null
        peerGoneGrace?.cancel()
        peerGoneGrace = null
        // 発信の続きも止める。終わった通話の offer が後から出来上がると、
        // 誰も見ていないセッションが1本残ることになる。
        placeJob?.cancel()
        placeJob = null
        watchers.forEach { it.cancel() }
        watchers.clear()
        session?.close()
        session = null
        appliedRemote = null
        muted = false
        speakerOn = false
        connectedAtMs = null
        peerCameraOn = false
        remoteVideo = null
        localVideo = null
        cameraOn = false
        screenSharing = false
        sharePending = false
        peerScreenSharing = false
        ++shareGeneration
        peer = null
        appliedCandidates.clear()
        active = null
        state = null
        // 黙って失敗すると、通話後も端末が通話用の音声設定のまま残る。
        bestEffort("restore audio mode") {
            audioManager().mode = AudioManager.MODE_NORMAL
            audioManager().isSpeakerphoneOn = false
        }
    }

    /**
     * 会話に残る1行を書く。
     *
     * 通話の終わり方は6通りあり、全部 [teardown] を通る。各所で書くと二重に書く機会が 6回できる。書くのは発信側だけ（両方が書くと必ず2件になり、各自が測った通話時間で
     * 食い違う）。ネットワークの書き込みを待たずに投げっぱなしにする — 終わった通話が マイクを離すのを遅らせない。
     */
    private fun leaveRecordInThread() {
        val record = active ?: return
        val outcome = pendingOutcome ?: return
        pendingOutcome = null
        if (record.callerId != me) return

        val seconds =
            connectedAtMs
                ?.let { ((System.currentTimeMillis() - it) / 1000).toInt() }
                ?.coerceIn(0, MAX_CALL_SECONDS) ?: 0

        recordCall?.invoke(
            record.conversationId,
            listOfNotNull(me, peer),
            MessageContent.Call(
                video = record.kind == CallKind.Video,
                outcome = outcome,
                // 時間を書くのは繋がった通話だけ。誰も出なかった呼び出しの会話時間は0秒。
                seconds = if (outcome == CallOutcome.Completed) seconds else 0,
            ),
        )
    }

    private fun audioManager() = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    fun dismissFailure() {
        failure = null
    }

    fun reportFailure(message: String) {
        failure = message
    }
}

/**
 * 1日。
 *
 * firestore.rules の上限と同じ。ここで丸めておけば、時計が飛んだとき（時差や NTP 補正） 書き込みが失敗して行ごと消えるのではなく、変な数字が出るだけで済む。
 */
private const val MAX_CALL_SECONDS = 86_400
