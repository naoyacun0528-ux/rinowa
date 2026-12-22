import { doc, getDocFromServer } from "firebase/firestore";
import type { WebCrypto } from "./crypto";
import { db } from "./firebase";
import { commitMessage, persistently, RefusedError } from "./messageCommit";
import { notifyPeers } from "./notifications";
import { updateOutbox, type OutgoingMessage } from "./outbox";

/**
 * これより古い書きかけは、勝手に送らない。
 * 何時間も前に書いたものが、アプリを開き直したときに突然届くと、話の流れが変わっていて困る。
 */
export const AUTO_RESEND_MS = 10 * 60000;
/** これより古いメッセージの通知は、いまさら鳴らさない。 */
const NOTIFY_WITHIN_MS = 10 * 60000;

export const resumable = (row: OutgoingMessage, now = Date.now()) =>
  !row.acknowledgedAt && !row.refused && now - row.sentAt < AUTO_RESEND_MS;

type Host = {
  engine: () => WebCrypto | null;
  /** いまログインしているアカウント。 */
  owner: () => string | undefined;
  /** 送信待ちの1件が変わった。 */
  changed: (row: OutgoingMessage) => void;
  /** 自分の端末では、封をした時点で読めるようにしておく。 */
  sealed: (row: OutgoingMessage) => void;
};

/**
 * 送信待ちの列。会話ごとに、書いた順に1件ずつ送る。
 *
 * 前のものが通信のやり直しをしている間に、後のものが先に届いて順番が入れ替わらないように。
 * 画面を閉じても途中で捨てない。書きかけは端末に残り、10分以内に戻れば続きから送る。
 */
export class SendQueue {
  private lanes = new Map<string, Promise<unknown>>();
  private active = new Set<string>();
  private notifying = new Set<string>();
  private stop = new AbortController();
  constructor(private host: Host) {}

  /** ログアウトなどで、残りを止める。書きかけは端末に残る。 */
  close() {
    this.stop.abort();
  }

  busy(id: string) {
    return this.active.has(id);
  }

  private async save(row: OutgoingMessage) {
    await updateOutbox(row.owner, (rows) =>
      rows.some((item) => item.id === row.id)
        ? rows.map((item) => (item.id === row.id ? row : item))
        : [...rows, row],
    );
  }

  /** 送り終えたら返る。送れなければ投げる（その1件は「未送信」として残る）。 */
  send(row: OutgoingMessage): Promise<void> {
    if (this.active.has(row.id)) return Promise.resolve();
    this.active.add(row.id);
    const waiting: OutgoingMessage = { ...row, delivery: "sending", refused: undefined, notificationPending: !row.silent };
    this.host.changed(waiting);
    // 順番を待つ間に閉じられても残るように、列に並ぶ前に控える。
    const saved = this.save(waiting);
    const previous = this.lanes.get(row.conversation) || Promise.resolve();
    const turn = previous
      .catch(() => {})
      .then(async () => {
        await saved;
        await this.deliver(waiting);
      })
      .finally(() => {
        this.active.delete(row.id);
        if (this.lanes.get(row.conversation) === turn) this.lanes.delete(row.conversation);
      });
    this.lanes.set(row.conversation, turn);
    return turn;
  }

  private async deliver(original: OutgoingMessage) {
    let row = original;
    const signal = this.stop.signal;
    try {
      if (!row.ciphertext) {
        row = {
          ...row,
          ciphertext: await persistently(signal, () => {
            const engine = this.host.engine();
            if (!engine || this.host.owner() !== row.owner)
              throw new RefusedError("送信するアカウントが変更されました");
            return engine.encrypt(row.conversation, row.members, JSON.stringify(row.content));
          }),
        };
        this.host.sealed(row);
        await this.save(row);
      }
      // 前に届いていた場合も、同じ id なのでここで分かり、二重には届かない。
      row = { ...row, acknowledgedAt: await commitMessage(row, signal) };
      await this.save(row);
      this.host.changed(row);
      // 通知に失敗しても、届いたことが確定した送信を失敗に戻さない。
      void this.notify(row).catch(() => {});
    } catch (error) {
      const failed: OutgoingMessage = {
        ...row,
        delivery: "failed",
        ...(error instanceof RefusedError ? { refused: true } : {}),
      };
      if (!signal.aborted) this.host.changed(failed);
      await this.save(failed).catch(() => {});
      throw error;
    }
  }

  /** 返事を受け取る前に閉じられた、古い1件。実は届いていたなら、送信済みにする。 */
  async settle(row: OutgoingMessage) {
    if (row.acknowledgedAt || this.active.has(row.id)) return;
    const found = await getDocFromServer(doc(db, "conversations", row.conversation, "messages", row.id));
    if (!found.exists() || found.data().senderId !== row.owner) return;
    const settled = { ...row, acknowledgedAt: found.data().sentAt?.toMillis?.() || row.sentAt };
    await this.save(settled);
    this.host.changed(settled);
    await this.notify(settled);
  }

  /** 届いたメッセージを相手に知らせ、送信待ちから外す。 */
  async notify(row: OutgoingMessage) {
    if (!row.acknowledgedAt || this.notifying.has(row.id) || row.owner !== this.host.owner()) return;
    this.notifying.add(row.id);
    try {
      if (row.notificationPending && Date.now() - row.acknowledgedAt < NOTIFY_WITHIN_MS)
        await notifyPeers(row.conversation, "message", "", row.id);
      await updateOutbox(row.owner, (rows) => rows.filter((item) => item.id !== row.id));
      // 画面の行は、サーバーから同じ1件が届くまで残す。先に消すと、一瞬だけ吹き出しが消える。
      if (this.host.owner() === row.owner) this.host.changed({ ...row, notificationPending: false });
    } finally {
      this.notifying.delete(row.id);
    }
  }
}
