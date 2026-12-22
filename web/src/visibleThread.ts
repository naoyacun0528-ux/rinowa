import type { Message } from "./appModel";
import type { OutgoingMessage } from "./outbox";
import { retractionVisible } from "./retractMessage";

/**
 * 画面に出すメッセージの並び。サーバーから届いた行に、この端末の送信待ちを重ねる。
 *
 * - 取り消された行は、元の本文を見た人にだけ「取り消し」の印として残す。
 * - 送信待ちの行は、届いた行があればその中身と状態を重ね、まだ無ければ末尾に足す。
 * - 最後に送った時刻で並べ直す。
 */
export function visibleThread(
  messages: Message[],
  localMessages: OutgoingMessage[],
  uid: string | undefined,
  viewedIds: Set<string>,
): Message[] {
  const visible: Message[] = messages
    .filter(
      (row) =>
        !row.retracted ||
        (uid !== undefined &&
          retractionVisible(
            uid,
            row.senderId,
            row.retractedSeenBy,
            viewedIds.has(row.id),
          )),
    )
    .map((row) => {
      const local = localMessages.find((item) => item.id === row.id);
      return local && !row.retracted
        ? {
            ...row,
            content: local.content,
            sentAt: row.sentAt || local.acknowledgedAt || local.sentAt,
            // サーバーに届いた1件は、こちらの返事待ちが失敗していても送信済み。
            delivery: local.acknowledgedAt || (row.sentAt > 0 && !row.localWrite) ? undefined : local.delivery,
          }
        : row;
    });
  for (const local of localMessages)
    if (!messages.some((row) => row.id === local.id))
      visible.push({
        ...local,
        senderId: local.owner,
        kind: "enc",
        sentAt: local.acknowledgedAt || local.sentAt,
        delivery: local.acknowledgedAt ? undefined : local.delivery,
      });
  visible.sort((a, b) => a.sentAt - b.sentAt);
  return visible;
}
