import { useState } from "react";

const key = "rinowa-calls-relay-only";
/** 端末の設定。中継が取れないときも直接接続へ落とさない。 */
export function relayOnlyCalls() {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function callIceConfiguration(
  iceServers: RTCIceServer[],
  relayOnly = relayOnlyCalls(),
): RTCConfiguration {
  if (
    relayOnly &&
    !iceServers.some((server) =>
      (Array.isArray(server.urls) ? server.urls : [server.urls]).some((url) =>
        /^turns?:/.test(url),
      ),
    )
  )
    throw new Error(
      "中継サーバーを取得できません。時間をおいてかけ直してください",
    );
  return { iceServers, iceTransportPolicy: relayOnly ? "relay" : "all" };
}

export function CallPrivacySettings() {
  const [enabled, setEnabled] = useState(relayOnlyCalls);
  const [error, setError] = useState("");
  return (
    <>
      <label className="row-button">
        通話は中継サーバーだけを使う
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => {
            const next = event.target.checked;
            try {
              localStorage.setItem(key, next ? "1" : "0");
              setEnabled(next);
              setError("");
            } catch {
              setError("設定を保存できませんでした");
            }
          }}
        />
      </label>
      <p>
        相手へIPアドレスを伝えません。次の通話から適用され、中継サーバーを使えないときは接続しません。
      </p>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
