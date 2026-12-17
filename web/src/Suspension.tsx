import { useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "./firebase";

/**
 * 運営がこのアカウントを止めているか。
 * 一度止まったら、ログアウトするまで画面はそのままにする。止まっているあいだに
 * 切れた監視は、解除されても自分では戻らないため。
 */
export function useSuspended(uid: string | undefined) {
  const [suspended, setSuspended] = useState<string | null>(null);
  useEffect(() => {
    if (!uid) return;
    return onSnapshot(
      doc(db, "suspended", uid),
      (snapshot) => {
        if (snapshot.exists()) setSuspended(uid);
      },
      () => {},
    );
  }, [uid]);
  return !!uid && suspended === uid;
}

export function SuspendedScreen({ onSignOut }: { onSignOut: () => void }) {
  return (
    <div className="loading">
      <p role="alert">このアカウントは利用停止中です。</p>
      <p>メッセージや設定は消えていません。</p>
      <button onClick={onSignOut}>ログアウト</button>
    </div>
  );
}
