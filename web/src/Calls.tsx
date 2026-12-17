import { friendlyMessage } from "./errorText";
import { loadIceLease } from "./callIce";
import { CallPresentation } from "./CallPresentation";
import type { CallChat as Chat, Call } from "./callTypes";
import { holdUpdate, useUpdateBlocker } from "./appCache";
import { useEffect, useRef, useState } from "react";
import { addCallVideoLane, ScreenShareLane } from "./callVideo";
import { useCallRingtone } from "./callRingtone";
import {
  addDoc,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import { db } from "./firebase";
import { WebCrypto } from "./crypto";
import { notifyPeers } from "./notifications";
import { iceLease, renewIceDuringCall } from "./iceLease";
import { CallCandidates } from "./callCandidates";
import { callIceConfiguration } from "./callPrivacy";

export function Calls({
  uid,
  chats,
  current,
  engine,
  onError,
}: {
  uid: string;
  chats: Chat[];
  current: Chat | null;
  engine: WebCrypto;
  onError: (error: string) => void;
}) {
  const [call, setCall] = useState<Call | null>(null),
    [status, setStatus] = useState(""),
    [muted, setMuted] = useState(false),
    [camera, setCamera] = useState(true);
  const [peerCamera, setPeerCamera] = useState(true);
  const [sharing, setSharing] = useState(false),
    [sharePending, setSharePending] = useState(false),
    [peerSharing, setPeerSharing] = useState(false);
  const screen = useRef<ScreenShareLane | null>(null);
  const remoteStream = useRef<MediaStream | null>(null);
  const canCapture =
    typeof navigator.mediaDevices?.getDisplayMedia === "function";
  const [elapsed, setElapsed] = useState(0),
    [switching, setSwitching] = useState(false);
  const [placing, setPlacing] = useState(false);
  useCallRingtone(!!call && status === "着信");
  useUpdateBlocker(!!call || !!status || switching || placing);
  const facing = useRef("user");
  const connection = useRef<RTCPeerConnection | null>(null),
    stream = useRef<MediaStream | null>(null),
    remote = useRef<HTMLVideoElement>(null),
    local = useRef<HTMLVideoElement>(null);
  const cleanup = useRef<(() => void) | null>(null),
    active = useRef<Call | null>(null),
    connectedAt = useRef(0),
    starting = useRef(false);
  const placement = useRef<object | null>(null);
  const rings = useRef(new Map<string, Call>()),
    finished = useRef(new Set<string>());
  function showIncoming() {
    if (active.current || placement.current) return;
    const incoming = [...rings.current.values()]
      .filter(
        (record) =>
          !finished.current.has(record.id) &&
          Date.now() - record.startedAt < 60000,
      )
      .sort((a, b) => b.startedAt - a.startedAt)[0];
    if (incoming) {
      active.current = incoming;
      setPeerCamera(incoming.kind === "video");
      setCall(incoming);
      setStatus("着信");
    }
  }
  const peer = (record: Call) => record.chat.members.find((id) => id !== uid)!;
  const callDoc = (record: Call) =>
    doc(db, "conversations", record.chat.id, "calls", record.id);
  const signal = (record: Call, who: string) =>
    doc(callDoc(record), "signals", who);
  useEffect(() => {
    if (!call) {
      setElapsed(0);
      return;
    }
    const timer = setInterval(() => {
      if (connectedAt.current)
        setElapsed(Math.floor((Date.now() - connectedAt.current) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [call?.id]);

  useEffect(() => {
    const listeners = chats
      .filter((chat) => chat.type === "direct" && chat.accepted.includes(uid))
      .map((chat) =>
        onSnapshot(
          query(
            collection(db, "conversations", chat.id, "calls"),
            orderBy("startedAt", "desc"),
            limit(5),
          ),
          (result) => {
            const incoming = result.docs.find((item) => {
              const value = item.data();
              return (
                !finished.current.has(item.id) &&
                value.callerId !== uid &&
                value.state === "ringing" &&
                Date.now() - (value.startedAt?.toMillis?.() || 0) < 60000
              );
            });
            if (incoming) {
              const value = incoming.data();
              rings.current.set(chat.id, {
                id: incoming.id,
                chat,
                callerId: value.callerId,
                kind: value.kind,
                state: value.state,
                startedAt: value.startedAt.toMillis(),
              });
            } else rings.current.delete(chat.id);
            showIncoming();
          },
          (e) => onError(friendlyMessage(e)),
        ),
      );
    return () => {
      listeners.forEach((stop) => stop());
      rings.current.clear();
    };
  }, [
    uid,
    chats.map((chat) => `${chat.id}:${chat.accepted.join(",")}`).join(","),
  ]);
  useEffect(
    () => () => {
      active.current = null;
      screen.current?.dispose();
      cleanup.current?.();
      stream.current?.getTracks().forEach((track) => track.stop());
      connection.current?.close();
    },
    [],
  );
  useEffect(() => {
    if (remote.current) remote.current.srcObject = remoteStream.current;
    if (local.current) local.current.srcObject = stream.current;
  }, [call?.id]);
  useEffect(() => {
    if (!call) return;
    const stop = onSnapshot(
      callDoc(call),
      (result) => {
        if (result.data()?.state === "ended")
          void finish(false, result.data()?.endReason || "hangup", call.id);
      },
      (e) => {
        if (active.current?.id === call.id) onError(friendlyMessage(e));
      },
    );
    const expiry = setTimeout(
      () => {
        if (!connectedAt.current && active.current?.id === call.id)
          void finish(true, "missed", call.id);
      },
      Math.max(1000, 60000 - (Date.now() - call.startedAt)),
    );
    return () => {
      stop();
      clearTimeout(expiry);
    };
  }, [call?.id]);

  async function finish(
    write = true,
    reason = "hangup",
    expectedId = active.current?.id,
    clearSignal = true,
  ) {
    if (expectedId !== active.current?.id) return;
    const release = holdUpdate();
    try {
      await finishImpl(write, reason, clearSignal);
    } finally {
      release();
    }
  }
  async function finishImpl(
    write = true,
    reason = "hangup",
    clearSignal = true,
  ) {
    const record = active.current;
    if (record) finished.current.add(record.id);
    active.current = null;
    starting.current = false;
    cleanup.current?.();
    cleanup.current = null;
    screen.current?.dispose();
    screen.current = null;
    remoteStream.current = null;
    connection.current?.close();
    connection.current = null;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    setCall(null);
    setStatus("");
    setMuted(false);
    setCamera(true);
    setPeerCamera(true);
    facing.current = "user";
    setSwitching(false);
    setSharing(false);
    setSharePending(false);
    setPeerSharing(false);
    const completed = connectedAt.current > 0;
    const seconds = completed
      ? Math.min(86400, Math.floor((Date.now() - connectedAt.current) / 1000))
      : 0;
    connectedAt.current = 0;
    showIncoming();
    if (!record) return;
    try {
      if (write)
        await updateDoc(callDoc(record), {
          state: "ended",
          endedAt: serverTimestamp(),
          endReason: reason,
        });
      if (clearSignal) await deleteDoc(signal(record, uid));
      if (record.callerId === uid) {
        const ciphertext = await engine.encrypt(
          record.chat.id,
          record.chat.members,
          JSON.stringify({
            t: "call",
            v: record.kind === "video",
            o: completed
              ? "completed"
              : reason === "declined"
                ? "declined"
                : reason === "missed"
                  ? "missed"
                  : "failed",
            sec: seconds,
          }),
        );
        await addDoc(
          collection(db, "conversations", record.chat.id, "messages"),
          {
            senderId: uid,
            kind: "enc",
            ciphertext,
            sentAt: serverTimestamp(),
            reactions: {},
          },
        );
        await updateDoc(doc(db, "conversations", record.chat.id), {
          lastMessage: {
            preview: "🔒 メッセージ",
            senderId: uid,
            kind: "enc",
            sentAt: serverTimestamp(),
          },
          lastMessageAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (e) {
      onError(friendlyMessage(e));
    }
  }

  async function setup(record: Call, outgoing: boolean) {
    if (
      starting.current ||
      active.current?.id !== record.id ||
      connection.current
    )
      return;
    starting.current = true;
    if (!outgoing) setStatus("接続中");
    let claimed = outgoing;
    try {
      if (!outgoing)
        await runTransaction(db, async (transaction) => {
          const snapshot = await transaction.get(callDoc(record));
          if (snapshot.data()?.state !== "ringing")
            throw new Error("この着信は終了したか、別の端末で応答されました");
          transaction.update(callDoc(record), {
            state: "connecting",
            answeredBy: uid,
            answeredAt: serverTimestamp(),
          });
        });
      claimed = true;
      if (active.current?.id !== record.id) return;
      const media = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: record.kind === "video",
      });
      if (active.current?.id !== record.id) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = media;
      if (local.current) local.current.srcObject = media;
      setPeerCamera(record.kind === "video");
      let lease = iceLease({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
        expiresIn: 30,
      });
      try {
        lease = await loadIceLease();
      } catch {
        if (active.current?.id === record.id)
          setStatus("中継サーバーを取得できません。接続を試しています");
      }
      if (active.current?.id !== record.id) return;
      const pc = new RTCPeerConnection(callIceConfiguration(lease.iceServers));
      connection.current = pc;
      const lane = addCallVideoLane(pc, media);
      screen.current = new ScreenShareLane(lane, media, (sharing, preview) => {
        if (active.current?.id !== record.id) return;
        setSharing(sharing);
        if (local.current) local.current.srcObject = preview;
        void setDoc(
          signal(record, uid),
          {
            cameraOn: sharing || !!media.getVideoTracks()[0]?.enabled,
            screenSharing: sharing,
          },
          { merge: true },
        ).catch((e) => onError(friendlyMessage(e)));
      });
      const received = new MediaStream();
      remoteStream.current = received;
      pc.ontrack = (event) => {
        if (active.current?.id !== record.id) return;
        if (!received.getTracks().includes(event.track))
          received.addTrack(event.track);
        if (remote.current) {
          remote.current.srcObject = received;
          void remote.current.play().catch(() => {
            if (active.current?.id === record.id)
              setStatus("画面をタップして音声を再生してください");
          });
        }
      };
      pc.onicecandidate = (event) => {
        if (!event.candidate) return;
        const candidate = event.candidate;
        void engine
          .encrypt(record.chat.id, record.chat.members, candidate.candidate)
          .then((ciphertext) => {
            if (active.current?.id === record.id)
              return setDoc(
                signal(record, uid),
                {
                  candidates: arrayUnion({
                    candidate: ciphertext,
                    sdpMid: candidate.sdpMid || "",
                    sdpMLineIndex: candidate.sdpMLineIndex || 0,
                  }),
                },
                { merge: true },
              );
          })
          .catch((e) => {
            if (active.current?.id === record.id) onError(friendlyMessage(e));
          });
      };
      pc.onconnectionstatechange = () => {
        if (active.current?.id !== record.id || connection.current !== pc)
          return;
        if (pc.connectionState === "connected") {
          connectedAt.current ||= Date.now();
          setStatus("通話中");
          void updateDoc(callDoc(record), { state: "active" }).catch((e) =>
            onError(friendlyMessage(e)),
          );
        }
        if (pc.connectionState === "failed") {
          onError("通話を接続できませんでした");
          void finish(true, "failed", record.id);
        }
      };
      async function description(type: "offer" | "answer", iceRestart = false) {
        const value =
          type === "offer"
            ? await pc.createOffer({ iceRestart })
            : await pc.createAnswer();
        if (active.current?.id !== record.id) return;
        await pc.setLocalDescription(value);
        const ciphertext = await engine.encrypt(
          record.chat.id,
          record.chat.members,
          value.sdp!,
        );
        if (active.current?.id !== record.id) return;
        for (;;) {
          if (active.current?.id !== record.id) return;
          try {
            await setDoc(
              signal(record, uid),
              { sdpType: type, sdp: ciphertext },
              { merge: true },
            );
            break;
          } catch (error) {
            if (type !== "answer" || !connectedAt.current) throw error;
            await new Promise((resolve) => setTimeout(resolve, 15000));
          }
        }
      }
      let processing = Promise.resolve();
      const candidates = new CallCandidates();
      let appliedDescription = "";
      const isCurrent = () =>
        active.current?.id === record.id && pc.signalingState !== "closed";
      const stop = onSnapshot(
        signal(record, peer(record)),
        (result) => {
          const value = result.data();
          if (!value || !isCurrent()) return;
          setPeerCamera(value.cameraOn !== false);
          setPeerSharing(value.screenSharing === true);
          processing = processing
            .then(async () => {
              if (active.current?.id !== record.id) return;
              await engine.receive();
              if (!isCurrent()) return;
              if (value.sdp && value.sdp !== appliedDescription) {
                const plain = await engine.decrypt(
                  record.chat.id,
                  peer(record),
                  value.sdp,
                );
                if (!plain || !isCurrent()) return;
                if (value.sdpType === "offer" && pc.remoteDescription) {
                  try {
                    const renewed = await loadIceLease();
                    if (!isCurrent()) return;
                    pc.setConfiguration({
                      ...pc.getConfiguration(),
                      iceServers: renewed.iceServers,
                    });
                  } catch {
                    /* 認証情報の窓口が一時的に落ちている間は、今の経路を使い続ける。 */
                  }
                }
                await pc.setRemoteDescription({
                  type: value.sdpType,
                  sdp: plain,
                });
                appliedDescription = value.sdp;
                if (value.sdpType === "offer") await description("answer");
              }
              for (const entry of value.candidates || []) {
                if (candidates.has(entry.candidate)) continue;
                const plain = await engine.decrypt(
                  record.chat.id,
                  peer(record),
                  entry.candidate,
                );
                if (!plain || !isCurrent()) return;
                candidates.add(entry.candidate, {
                  candidate: plain,
                  sdpMid: entry.sdpMid,
                  sdpMLineIndex: entry.sdpMLineIndex,
                });
              }
              await candidates.apply(pc);
            })
            .catch((e) => {
              if (active.current?.id === record.id) {
                onError(friendlyMessage(e));
                void finish(true, "failed");
              }
            });
        },
        (e) => onError(friendlyMessage(e)),
      );
      const timeout = setTimeout(() => {
        if (!connectedAt.current && active.current?.id === record.id)
          void finish(true, "missed");
      }, 35000);
      const stopRenewal = renewIceDuringCall(
        pc,
        lease,
        loadIceLease,
        outgoing,
        async () => {
          const value = await pc.createOffer({ iceRestart: true });
          const ciphertext = await engine.encrypt(
            record.chat.id,
            record.chat.members,
            value.sdp!,
          );
          let applied = false;
          return async () => {
            if (!isCurrent()) return;
            if (!applied) {
              await pc.setLocalDescription(value);
              applied = true;
            }
            if (isCurrent())
              await setDoc(
                signal(record, uid),
                { sdpType: "offer", sdp: ciphertext },
                { merge: true },
              );
          };
        },
      );
      cleanup.current = () => {
        stopRenewal();
        stop();
        clearTimeout(timeout);
      };
      if (outgoing) await description("offer");
    } catch (e) {
      if (active.current?.id === record.id) {
        onError(friendlyMessage(e));
        await finish(claimed, "failed", record.id, claimed);
      }
    } finally {
      if (active.current?.id === record.id) starting.current = false;
    }
  }
  async function place(kind: string) {
    if (
      !current ||
      active.current ||
      placement.current ||
      current.type !== "direct"
    )
      return;
    const pending = {};
    placement.current = pending;
    setPlacing(true);
    try {
      const reference = await addDoc(
        collection(db, "conversations", current.id, "calls"),
        { callerId: uid, kind, state: "ringing", startedAt: serverTimestamp() },
      );
      void notifyPeers(current.id, "call", reference.id).catch((e) =>
        onError(friendlyMessage(e)),
      );
      const record = {
        id: reference.id,
        chat: current,
        callerId: uid,
        kind,
        state: "ringing",
        startedAt: Date.now(),
      };
      active.current = record;
      setPeerCamera(kind === "video");
      setCall(record);
      setStatus("呼び出し中");
      placement.current = null;
      setPlacing(false);
      await setup(record, true);
    } catch (e) {
      onError(friendlyMessage(e));
    } finally {
      if (placement.current === pending) {
        placement.current = null;
        setPlacing(false);
        showIncoming();
      }
    }
  }
  async function switchCamera() {
    const record = active.current,
      media = stream.current,
      pc = connection.current;
    if (!record || !media || !pc || switching || sharing || sharePending)
      return;
    setSwitching(true);
    let replacement: MediaStream | undefined;
    try {
      const next = facing.current === "user" ? "environment" : "user";
      replacement = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: next } },
      });
      if (active.current?.id !== record.id || stream.current !== media) return;
      const track = replacement.getVideoTracks()[0],
        old = media.getVideoTracks()[0];
      const sender = pc
        .getSenders()
        .find((sender) => sender.track?.kind === "video");
      if (!track || !sender) throw new Error("カメラを切り替えられません");
      track.enabled = camera;
      await sender.replaceTrack(track);
      if (active.current?.id !== record.id || stream.current !== media) return;
      if (old) {
        media.removeTrack(old);
        old.stop();
      }
      media.addTrack(track);
      facing.current = next;
      if (local.current)
        local.current.srcObject = new MediaStream(media.getTracks());
      replacement = undefined;
    } catch {
      if (active.current?.id === record.id)
        onError("カメラを切り替えられませんでした");
    } finally {
      replacement?.getTracks().forEach((track) => track.stop());
      if (active.current?.id === record.id) setSwitching(false);
    }
  }
  async function toggleCamera() {
    const record = active.current,
      pc = connection.current,
      media = stream.current;
    if (
      !record ||
      !pc ||
      !media ||
      !connectedAt.current ||
      switching ||
      sharing ||
      sharePending
    )
      return;
    const old = media.getVideoTracks()[0];
    let selected: MediaStream | null = null;
    setSwitching(true);
    try {
      let enabled = !old?.enabled;
      if (!old || old.readyState === "ended") {
        const lane = pc
          .getTransceivers()
          .find((item) => item.receiver.track.kind === "video");
        if (
          !lane ||
          !["sendrecv", "sendonly"].includes(lane.currentDirection || "")
        )
          throw Error("相手も最新版を使用してください");
        selected = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: facing.current },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        });
        if (active.current?.id !== record.id) return;
        const track = selected.getVideoTracks()[0];
        await lane.sender.replaceTrack(track);
        if (active.current?.id !== record.id) return;
        if (old) {
          media.removeTrack(old);
          old.stop();
        }
        media.addTrack(track);
        selected = null;
        enabled = true;
      } else {
        old.enabled = enabled;
        if (!enabled) {
          await pc
            .getSenders()
            .find((sender) => sender.track === old)
            ?.replaceTrack(null);
          media.removeTrack(old);
          old.stop();
        }
      }
      setCamera(enabled);
      if (local.current)
        local.current.srcObject = new MediaStream(media.getTracks());
      await setDoc(
        signal(record, uid),
        { cameraOn: enabled, screenSharing: false },
        { merge: true },
      );
    } catch (e) {
      if (active.current?.id === record.id)
        onError(
          friendlyMessage(e, "カメラを切り替えられませんでした"),
        );
    } finally {
      selected?.getTracks().forEach((track) => track.stop());
      if (active.current?.id === record.id) setSwitching(false);
    }
  }
  async function toggleShare() {
    const lane = screen.current,
      record = active.current;
    if (!lane || !record || !connectedAt.current || sharePending || switching)
      return;
    if (!lane.available) {
      onError("画面共有には相手も最新版を使用してください");
      return;
    }
    setSharePending(true);
    try {
      if (lane.sharing) await lane.stop();
      else
        await lane.start(() =>
          navigator.mediaDevices.getDisplayMedia({
            video: {
              width: { ideal: 1280 },
              height: { ideal: 720 },
              frameRate: { ideal: 15, max: 30 },
            },
            audio: false,
          }),
        );
    } catch (e) {
      if (
        active.current?.id === record.id &&
        !(e instanceof DOMException && e.name === "NotAllowedError")
      )
        onError(
          friendlyMessage(e, "画面共有を開始できませんでした"),
        );
    } finally {
      if (active.current?.id === record.id) setSharePending(false);
    }
  }
  const cameraVisible =
    !!stream.current?.getVideoTracks()[0]?.enabled &&
    stream.current?.getVideoTracks()[0]?.readyState !== "ended" &&
    !sharing;
  return (
    <CallPresentation
      current={current}
      uid={uid}
      call={call}
      status={status}
      elapsed={elapsed}
      sharing={sharing}
      peerSharing={peerSharing}
      cameraVisible={cameraVisible}
      peerCamera={peerCamera}
      muted={muted}
      switching={switching}
      sharePending={sharePending}
      connected={!!connectedAt.current}
      canCapture={canCapture}
      local={local}
      remote={remote}
      onPlace={(kind) => void place(kind)}
      onAnswer={() => {
        if (call) void setup(call, false);
      }}
      onToggleMute={() => {
        stream.current?.getAudioTracks().forEach((track) => {
          track.enabled = muted;
        });
        setMuted(!muted);
      }}
      onToggleCamera={toggleCamera}
      onSwitchCamera={switchCamera}
      onToggleShare={toggleShare}
      onFinish={() => {
        void finish(true, status === "着信" ? "declined" : "hangup");
      }}
    />
  );
}
