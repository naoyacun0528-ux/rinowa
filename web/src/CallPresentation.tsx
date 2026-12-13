import type { RefObject } from "react";
import {
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  SwitchCamera,
  Video,
  VideoOff,
  MonitorUp,
  MonitorOff,
} from "lucide-react";
import { formatDuration } from "./format";
import type { Call, CallChat } from "./callTypes";

type Props = {
  current: CallChat | null;
  uid: string;
  call: Call | null;
  status: string;
  elapsed: number;
  sharing: boolean;
  peerSharing: boolean;
  cameraVisible: boolean;
  peerCamera: boolean;
  muted: boolean;
  switching: boolean;
  sharePending: boolean;
  connected: boolean;
  canCapture: boolean;
  local: RefObject<HTMLVideoElement | null>;
  remote: RefObject<HTMLVideoElement | null>;
  onPlace: (kind: "audio" | "video") => void;
  onAnswer: () => void;
  onToggleMute: () => void;
  onToggleCamera: () => Promise<void>;
  onSwitchCamera: () => Promise<void>;
  onToggleShare: () => Promise<void>;
  onFinish: () => void;
};
/** 通信状態はCallsに置き、画面・ボタン・動画の表示だけを受け持つ。 */
export function CallPresentation({
  current,
  uid,
  call,
  status,
  elapsed,
  sharing,
  peerSharing,
  cameraVisible,
  peerCamera,
  muted,
  switching,
  sharePending,
  connected,
  canCapture,
  local,
  remote,
  onPlace,
  onAnswer,
  onToggleMute,
  onToggleCamera,
  onSwitchCamera,
  onToggleShare,
  onFinish,
}: Props) {
  return (
    <>
      {current?.type === "direct" && (
        <div className="call-actions">
          <button
            disabled={!!call || !current.accepted.includes(uid)}
            onClick={() => onPlace("audio")}
            aria-label="音声通話"
          >
            <Phone size={21} />
          </button>
          <button
            disabled={!!call || !current.accepted.includes(uid)}
            onClick={() => onPlace("video")}
            aria-label="ビデオ通話"
          >
            <Video size={21} />
          </button>
        </div>
      )}
      {call && (
        <div
          className={`call-overlay${peerSharing ? " screen-sharing" : ""}`}
          role="dialog"
          aria-label="通話"
        >
          <h2>
            {sharing || peerSharing
              ? "画面共有"
              : cameraVisible || peerCamera
                ? "ビデオ通話"
                : "音声通話"}
          </h2>
          <p role="status">{status}</p>
          {status === "通話中" && (
            <time className="call-timer">{formatDuration(elapsed)}</time>
          )}
          {status === "通話中" &&
            !peerCamera &&
            (cameraVisible || call.kind === "video") && (
              <p>相手のカメラはオフです</p>
            )}
          <video
            style={{
              visibility: peerCamera ? "visible" : "hidden",
              height: peerCamera ? undefined : 0,
              objectFit: peerSharing ? "contain" : "cover",
            }}
            ref={remote}
            autoPlay
            playsInline
            onClick={() => remote.current?.play()}
          />
          <video
            style={{
              display: cameraVisible || sharing ? undefined : "none",
              objectFit: sharing ? "contain" : "cover",
            }}
            className="local-video"
            ref={local}
            autoPlay
            muted
            playsInline
          />
          {sharing && <p>選択した画面を相手に共有しています</p>}
          <div className="call-controls">
            {status === "着信" ? (
              <button className="primary" onClick={() => onAnswer()}>
                <Phone size={20} />
                応答
              </button>
            ) : (
              <>
                <button aria-pressed={muted} onClick={onToggleMute}>
                  {muted ? <MicOff size={20} /> : <Mic size={20} />}{" "}
                  {muted ? "ミュート解除" : "ミュート"}
                </button>
                <button
                  disabled={!connected || switching || sharing || sharePending}
                  aria-pressed={cameraVisible}
                  onClick={() => void onToggleCamera()}
                >
                  {cameraVisible ? <VideoOff size={20} /> : <Video size={20} />}{" "}
                  {cameraVisible ? "音声に切り替え" : "ビデオに切り替え"}
                </button>
                {cameraVisible && (
                  <button
                    disabled={switching || sharing || sharePending}
                    onClick={() => void onSwitchCamera()}
                  >
                    <SwitchCamera size={20} />
                    カメラ切り替え
                  </button>
                )}
                {canCapture && (
                  <button
                    disabled={!connected || sharePending || switching}
                    aria-pressed={sharing}
                    onClick={() => void onToggleShare()}
                  >
                    {sharing ? (
                      <MonitorOff size={20} />
                    ) : (
                      <MonitorUp size={20} />
                    )}{" "}
                    {sharePending
                      ? "共有を準備中"
                      : sharing
                        ? "共有を停止"
                        : "画面を共有"}
                  </button>
                )}
              </>
            )}
            <button className="danger" onClick={onFinish}>
              <PhoneOff size={20} />
              通話を終了
            </button>
          </div>
        </div>
      )}
    </>
  );
}
