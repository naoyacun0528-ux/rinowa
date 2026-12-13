package blog.nextlab.echo.calls

import blog.nextlab.echo.core.model.CallOutcome
import blog.nextlab.echo.core.model.ConversationId
import blog.nextlab.echo.core.model.UserId
import kotlinx.coroutines.CancellationException

/**
 * 通話のあいだ、中継（TURN）の資格情報を期限の前に取り直す。
 *
 * 取り直した中継を使い始めるには ICE のやり直しが要る。申し出（offer）を出すのは発信側だけで、
 * 受けた側は届いた申し出に答えるときに自分の資格情報を新しくする（CallController.watchSignals）。
 * 失敗しても通話は切らない。今つながっている経路はそのまま使い、少し待ってやり直す。
 */
internal suspend fun renewIceWhileCurrent(
    session: WebRtcSession,
    record: CallRecord,
    me: UserId,
    initial: IceServers.Lease,
    signaling: CallSignaling,
    peer: () -> UserId?,
    seal: suspend (ConversationId, UserId, String) -> String?,
    isCurrent: () -> Boolean,
) {
    var lease = initial
    var restartPending = false
    var pendingOffer: String? = null
    var pendingSealed: String? = null
    while (isCurrent()) {
        kotlinx.coroutines.delay(if (restartPending) 5_000 else lease.renewAfterMs())
        if (!isCurrent()) break
        try {
            if (!restartPending) {
                val next = IceServers.lease(force = true)
                if (!isCurrent()) break
                if (
                    IceServers.hasRelay(next.servers) &&
                        next.expiresAtMs > lease.expiresAtMs
                ) {
                    check(session.updateIceServers(next.servers)) {
                        "ICE configuration rejected"
                    }
                    restartPending = record.callerId == me
                }
                lease = next
            }
            // 更新を始めるのは発信側だけ。申し出がぶつからないように。
            if (restartPending && (pendingOffer != null || session.signalingStable)) {
                val offer =
                    pendingOffer
                        ?: session.createOffer(iceRestart = true).also { pendingOffer = it }
                if (!isCurrent()) break
                val sealed =
                    pendingSealed
                        ?: (seal(record.conversationId, peer() ?: break, offer)
                                ?: error("ICE description unavailable"))
                            .also { pendingSealed = it }
                if (!isCurrent()) break
                signaling
                    .putDescription(record.conversationId, record.id, me, "offer", sealed)
                    .getOrThrow()
                restartPending = false
                pendingOffer = null
                pendingSealed = null
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            blog.nextlab.echo.crypto.CryptoProblems.record("call/ice-renewal", error)
            kotlinx.coroutines.delay(15_000)
        }
    }
}

/**
 * 返事（answer）を送る。
 *
 * つながったあと（ICE のやり直し）は、送れるまで15秒おきにやり直す。今の経路はまだ使えるので、
 * 失敗で通話を切らない。最初の接続のときは失敗をそのまま投げ、呼び出し側が通話を失敗にする。
 */
internal suspend fun putAnswerWhileCurrent(
    signaling: CallSignaling,
    conversationId: ConversationId,
    callId: CallId,
    me: UserId,
    sealedAnswer: String,
    connected: () -> Boolean,
    isCurrent: () -> Boolean,
) {
    while (isCurrent()) {
        try {
            signaling.putDescription(conversationId, callId, me, "answer", sealedAnswer).getOrThrow()
            break
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!connected()) throw error
            blog.nextlab.echo.crypto.CryptoProblems.record("call/ice-answer-retry", error)
            kotlinx.coroutines.delay(15_000)
        }
    }
}

/** 通話が終わったときにスレッドに残す結果。音が流れていれば、切り方を問わず「通話した」。 */
internal fun outcomeOf(reason: CallEndReason?, connected: Boolean): CallOutcome =
    when {
        connected -> CallOutcome.Completed
        reason == CallEndReason.Declined -> CallOutcome.Declined
        reason == CallEndReason.Busy -> CallOutcome.Declined
        reason == CallEndReason.Failed -> CallOutcome.Failed
        else -> CallOutcome.Missed
    }
