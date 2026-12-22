import { useEffect, useState } from "react";
import type { WebCrypto } from "./crypto";
import { DeviceVerificationPage } from "./DeviceVerificationPage";
import { DeviceVerificationError, type TrustedDevice } from "./deviceVerification";

const dateFormat = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "numeric", day: "numeric" });

/** 種類。名乗っていない端末は、古い版でログインしたもの。 */
function deviceKind(row: TrustedDevice) {
  return row.platform === "android" ? "Androidアプリ" : row.platform === "web" ? "ウェブ" : "古い版の端末";
}

/** 名前の無い端末は、IDの末尾で見分ける。 */
function deviceName(row: TrustedDevice) {
  return row.label || `名前のない端末（${row.device.slice(-4)}）`;
}

/**
 * ログイン中の端末。メールの認証コードで確認した端末を並べ、ほかの端末を取り消せる。
 * 取り消すとその端末の暗号鍵が消え、新しいメッセージを読めなくなる。もう一度使うにはメールの確認が要る。
 */
export function DeviceSettings({ engine, onError }: { engine: WebCrypto | null; onError: (message: string) => void }) {
  const [devices, setDevices] = useState<TrustedDevice[] | null>(null);
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState(false);
  // 合言葉が手元に無い端末。メールのコードで確認し直せば、新しい合言葉がもらえる。
  const [verifying, setVerifying] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!engine) return;
    let alive = true;
    setFailed(false);
    engine
      .listDevices()
      .then((rows) => alive && setDevices(rows))
      .catch((error) => {
        if (!alive) return;
        if (error instanceof DeviceVerificationError && error.status === 403) setVerifying(true);
        else setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [engine, attempt]);

  async function revoke(row: TrustedDevice) {
    if (!engine || busy) return;
    if (!window.confirm(`「${deviceName(row)}」を取り消しますか？\nこの端末では新しいメッセージを読めなくなります。もう一度使うには、メールの認証コードが必要です。`)) return;
    setBusy(row.device);
    try {
      await engine.revokeDevice(row.device);
      setDevices((rows) => rows?.filter((value) => value.device !== row.device) ?? null);
      onError("端末を取り消しました");
    } catch {
      onError("取り消せませんでした。通信を確かめて、もう一度お試しください");
    } finally {
      setBusy("");
    }
  }

  if (engine && verifying)
    return (
      <DeviceVerificationPage
        again
        engine={engine}
        onTrusted={() => {
          setVerifying(false);
          setAttempt((value) => value + 1);
        }}
        onSignOut={() => {
          setVerifying(false);
          setFailed(true);
        }}
      />
    );
  return (
    <>
      <p>メールの認証コードで確認した端末です。心当たりのない端末や、手放した端末は取り消してください。「古い版の端末」は、名前を伝える前の版のアプリで確認した端末です。その端末で最新版を開くと名前が付きます。</p>
      {failed ? (
        <>
          <p role="alert">端末の一覧を読み込めませんでした。</p>
          <button className="row-button" onClick={() => setAttempt((value) => value + 1)}>
            もう一度読み込む
          </button>
        </>
      ) : devices === null ? (
        <p>読み込み中…</p>
      ) : (
        devices.map((row) => (
          <div className="info-card device-row" key={row.device}>
            <span>
              <strong>{deviceName(row)}</strong>
              <small>
                {deviceKind(row)}
                {" ・ "}
                {row.verifiedAt ? `${dateFormat.format(new Date(row.verifiedAt))}に確認` : "確認日不明"}
              </small>
            </span>
            {row.current ? (
              <small>この端末</small>
            ) : (
              <button disabled={!!busy} onClick={() => void revoke(row)}>
                {busy === row.device ? "取り消し中…" : "取り消す"}
              </button>
            )}
          </div>
        ))
      )}
      <p className="device-note">取り消しても、その端末にすでに保存されているメッセージは消えません。この端末から抜けるときは「サインアウト」を使ってください。</p>
    </>
  );
}
