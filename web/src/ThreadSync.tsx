import { useEffect, useState } from "react";
import type { Message } from "./appModel";
import { Modal } from "./Modal";

// 鍵の受け渡しが終わった時刻。会話を開く前に終わっていることもあるので、部品の外で覚える。
let syncedAt = 0;
window.addEventListener("rinowa-history-synced", () => {
  syncedAt = Date.now();
});

/** まだ復号できていない行。吹き出しにはせず、同期の表示にまとめる。 */
export const awaitingText = (row: Message) =>
  row.kind === "enc" && !row.retracted && !row.content && !row.text && !row.delivery;

/**
 * 復号できていないメッセージの状況。
 *
 * 鍵は同じアカウントの端末が開いている間しか届かない。「読み込み中」とだけ出すと
 * 待てば終わるように見えるので、何を待っているかと、何をすれば進むかを書く。
 */
export function ThreadSync({
  rows,
  alone,
  onHide,
}: {
  rows: Message[];
  alone: boolean;
  onHide: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const waiting = rows.length > 0;
  const [since, setSince] = useState(0);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!waiting) {
      setSince(0);
      return;
    }
    setSince(Date.now());
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [waiting]);

  if (!waiting) return null;
  const elapsed = since ? now - since : 0;
  // すぐ復号できるときに、帯を一瞬だけ出さない。
  if (!alone && elapsed < 600) return null;

  const settled = syncedAt > 0 && now - Math.max(syncedAt, since) > 5000;
  const lost = rows.every(
    (row) => (row.missingKey && settled) || (row.unreadable && elapsed > 20000),
  );
  const className = `thread-sync ${alone ? "alone" : "bar"}`;
  // 鍵を持つ端末がもう無いと、同期は終わらない。しばらく進まなければ消せるようにする。
  const hide = (lost || elapsed > 8000) && (
    <>
      <button type="button" className="text-button" onClick={() => setAsking(true)}>
        読めないメッセージを消す
      </button>
      {asking && (
        <Modal title="読めないメッセージを消す" className="confirm-dialog" onClose={() => setAsking(false)}>
          <h2>読めないメッセージを消しますか？</h2>
          <p>すべての会話から、このブラウザで読めないメッセージをまとめて消します。</p>
          <p>相手や、ほかの端末からは消えません。あとでバックアップを復元したり鍵が届いたりすれば、また表示されます。</p>
          <div className="confirm-actions">
            <button type="button" onClick={() => setAsking(false)}>やめる</button>
            <button type="button" className="danger" onClick={() => { setAsking(false); onHide(); }}>消す</button>
          </div>
        </Modal>
      )}
    </>
  );
  if (lost)
    return (
      <div className={className} role="status">
        <span>この端末では読めないメッセージが{rows.length}件あります</span>
        {hide}
      </div>
    );
  return (
    <div className={className} role="status">
      <i className="thread-sync-spinner" aria-hidden="true" />
      <strong>
        {alone ? "メッセージを同期しています" : `${rows.length}件のメッセージを同期中`}
      </strong>
      {rows.some((row) => row.missingKey) && (
        <span>スマホから受け取っています。進まないときは、スマホの Rinowa を開いてください</span>
      )}
      {hide}
    </div>
  );
}

/**
 * 一覧の1行で、最新のメッセージの鍵を待っている間の表示。
 * 鍵を持つ端末がもう無いと待っても届かないので、いつまでも「同期中」とは言わない。
 */
export function SyncingPreview() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), 20000);
    return () => clearTimeout(timer);
  }, []);
  return <>{late ? "この端末ではまだ読めません" : "同期中…"}</>;
}
