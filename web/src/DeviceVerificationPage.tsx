import { BusyButton } from "./BusyButton";
import { useEffect, useState } from "react";
import type { WebCrypto } from "./crypto";
import { DeviceVerificationError } from "./deviceVerification";

const REASONS = {
  wrong: "コードが違います。もう一度確認してください。",
  expired: "コードの期限が切れました。もう一度送ってください。",
  locked: "間違いが続いたため、このコードは無効になりました。もう一度送ってください。",
  none: "先にコードを送ってください。",
} as const;

function failure(error: unknown) {
  if (error instanceof DeviceVerificationError) {
    if (error.status === 429)
      return "続けて送りすぎました。しばらくしてからお試しください。";
    if (error.status === 409)
      return "登録されているメールアドレスがありません。";
    if (error.status === 503)
      return "いまコードを送れません。しばらくしてからお試しください。";
  }
  return "接続できませんでした。もう一度お試しください。";
}

/**
 * 新しい端末でログインするときの確認。
 * 登録メールに届く6桁のコードを入力するまで、アプリには入れない。すでに使っている端末には出ない。
 */
export function DeviceVerificationPage({
  engine,
  onTrusted,
  onSignOut,
  again = false,
}: {
  engine: WebCrypto;
  onTrusted: () => void;
  onSignOut: () => void;
  /** 使用中の端末が、設定の中で確認し直すとき。[onSignOut] は「やめる」になる。 */
  again?: boolean;
}) {
  const [failed, setFailed] = useState(engine.trustState === "failed");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  // いま動いている操作。押したボタンだけに、処理中の印を出す。
  const [running, setRunning] = useState<"" | "retry" | "send" | "confirm">("");
  const busy = running !== "";
  const [message, setMessage] = useState("");
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setWait(wait - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [wait]);

  const retry = () => {
    setRunning("retry");
    void engine.ensureTrusted().finally(() => {
      setRunning("");
      if (engine.trustState === "trusted") onTrusted();
      else setFailed(engine.trustState === "failed");
    });
  };
  const send = () => {
    setRunning("send");
    setMessage("");
    void engine
      .sendDeviceCode()
      .then((seconds) => {
        setSent(true);
        setWait(seconds);
      })
      .catch((error) => setMessage(failure(error)))
      .finally(() => setRunning(""));
  };
  const confirm = () => {
    setRunning("confirm");
    setMessage("");
    void engine
      .submitDeviceCode(code)
      .then((result) => {
        if (result.verified) {
          onTrusted();
          return;
        }
        setMessage(REASONS[result.reason]);
        if (result.reason !== "wrong") setSent(false);
        setCode("");
      })
      .catch((error) => {
        // コードは合っていて、そのあとの通信だけ失敗したとき。コードを入れ直させず、続きからやり直す。
        setFailed(engine.trustState === "failed");
        setMessage(failure(error));
      })
      .finally(() => setRunning(""));
  };

  return (
    <div className={again ? "" : "auth-page"}>
      <div className={again ? "" : "auth-card"}>
        <h1>{again ? "この端末の確認" : "端末の確認"}</h1>
        {failed ? (
          <>
            <p role="alert">端末の確認に接続できませんでした。</p>
            <BusyButton className="primary wide" busy={running === "retry"} busyLabel="接続しています…" disabled={busy} onClick={retry}>
              もう一度試す
            </BusyButton>
          </>
        ) : !sent ? (
          <>
            <p>
              {again
                ? "この端末の確認情報が古くなっています。登録メールアドレスに届く認証コードで確認し直すと、端末の一覧と取り消しが使えるようになります。"
                : "この端末が本人のものかを確かめます。登録メールアドレスに届く認証コードを入力してください。前から使っている端末でも、一度だけお願いすることがあります。"}
            </p>
            <BusyButton className="primary wide" busy={running === "send"} busyLabel="送っています…" disabled={busy} onClick={send}>
              認証コードをメールで送る
            </BusyButton>
          </>
        ) : (
          <>
            <p>
              登録メールアドレスに6桁の認証コードを送りました。10分以内に入力してください。
            </p>
            <label className="field-label">
              認証コード
              <input
                className="field"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                disabled={busy}
                value={code}
                onChange={(event) =>
                  setCode(event.target.value.replace(/\D/g, ""))
                }
              />
            </label>
            <BusyButton
              className="primary wide"
              busy={running === "confirm"}
              busyLabel="確認しています…"
              disabled={busy || code.length !== 6}
              onClick={confirm}
            >
              {again ? "確認する" : "確認してログイン"}
            </BusyButton>
            <BusyButton
              className="row-button"
              busy={running === "send"}
              busyLabel="送っています…"
              disabled={busy || wait > 0}
              onClick={send}
            >
              {wait > 0 ? `コードを再送する（${wait}秒後）` : "コードを再送する"}
            </BusyButton>
          </>
        )}
        {message && <p role="alert">{message}</p>}
        <button className="row-button" disabled={busy} onClick={onSignOut}>
          {again ? "やめる" : "ログアウト"}
        </button>
      </div>
    </div>
  );
}
