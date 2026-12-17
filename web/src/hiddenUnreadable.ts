import { assertActiveOwner } from "./accountStorage";

// 「読めないメッセージを消す」を押した時刻。これより前の、復号できていない行は出さない。
// 何も削除しないので、あとで鍵が届いた行はそのまま戻ってくる。
export const hiddenUnreadableKey = (uid: string) => `rinowa-hide-unreadable:${uid}`;

export function loadHiddenBefore(uid: string) {
  try {
    return Number(localStorage.getItem(hiddenUnreadableKey(uid))) || 0;
  } catch {
    return 0;
  }
}

export function saveHiddenBefore(uid: string, before: number) {
  assertActiveOwner(uid);
  localStorage.setItem(hiddenUnreadableKey(uid), String(before));
}
