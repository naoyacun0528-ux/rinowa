import { auth } from './firebase';
import { appCheckHeaders } from './attestation';
import config from './firebase-config.json';
import type { OutgoingMessage } from './outbox';
import { checkActiveOwner } from './accountStorage';

/** 通信の悪さが原因で、あとでやり直せば通るかもしれない失敗。 */
class Retryable extends Error {}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  const done = () => { clearTimeout(timer); window.removeEventListener('online', done); signal.removeEventListener('abort', done); resolve(); };
  // 回線が戻ったら、待ち時間を待たずにすぐやり直す。
  const timer = setTimeout(done, ms);
  window.addEventListener('online', done, { once: true });
  signal.addEventListener('abort', done, { once: true });
});

/**
 * 送信する。通信が悪いときは、利用者に失敗を見せる前に自動でやり直す（LINEのように、電波が弱くても待てば届く）。
 *
 * 1回目が届いていたのに返事だけ失われた場合に二重に送らないよう、やり直しの前にメッセージの有無を確かめる
 * （同じIDの書き込みは「まだ無い」ときだけ通る）。回線が戻る・画面を閉じる・2分たつまで続ける。
 */
export async function commitMessage(row: OutgoingMessage, signal: AbortSignal): Promise<number> {
  const waits = [1500, 3000, 6000, 10000, 15000, 20000, 30000];
  const deadline = Date.now() + 120000;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await commitOnce(row, signal);
    } catch (error) {
      const retry = error instanceof Retryable || (error as { name?: string })?.name === 'AbortError' || error instanceof TypeError;
      if (signal.aborted || !retry || attempt >= waits.length || Date.now() > deadline) {
        if (error instanceof Retryable) throw new Error(error.message);
        throw error;
      }
      await sleep(waits[attempt], signal);
    }
  }
}

async function commitOnce(row: OutgoingMessage, signal: AbortSignal): Promise<number> {
  signal.throwIfAborted();
  const user = auth.currentUser;
  if (!user || user.uid !== row.owner || !row.ciphertext) throw new Error('送信するアカウントを確認してください');
  if (!navigator.onLine) throw new Retryable('オフラインです。接続後に再送してください');
  const root = `projects/${config.projectId}/databases/(default)/documents`;
  const conversation = `${root}/conversations/${row.conversation}`;
  const text = (value: string) => ({ stringValue: value });
  const fields = {
    senderId: text(row.owner), kind: text('enc'), ciphertext: text(row.ciphertext), reactions: { mapValue: { fields: {} } },
    ...(row.replyToId ? { replyToId: text(row.replyToId), replyToName: text(row.replyToName || ''), replyToExcerpt: text('🔒 メッセージ') } : {}),
  };
  const transform = (fieldPath: string) => ({ fieldPath, setToServerValue: 'REQUEST_TIME' });
  const base = import.meta.env.VITE_FIREBASE_EMULATOR === '1' ? 'http://127.0.0.1:8080' : 'https://firestore.googleapis.com';
  const body = JSON.stringify({ writes: [
      { update: { name: `${conversation}/messages/${row.id}`, fields }, currentDocument: { exists: false }, updateTransforms: [transform('sentAt')] },
      { update: { name: conversation, fields: { lastMessage: { mapValue: { fields: { preview: text('🔒 メッセージ'), senderId: text(row.owner), kind: text('enc') } } } } },
        updateMask: { fieldPaths: ['lastMessage'] }, currentDocument: { exists: true }, updateTransforms: [transform('lastMessage.sentAt'), transform('lastMessageAt'), transform('updatedAt')] },
    ] });
  const controller = new AbortController(), abort = () => controller.abort(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
  // トークンの更新が終わらない場合も、時間で打ち切ってやり直す。
  const token = await Promise.race([user.getIdToken(), new Promise<never>((_, reject) => setTimeout(() => reject(new Retryable('ログインの確認に時間がかかっています')), 10000))]);
  const headers = { ...(await appCheckHeaders()), Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  await checkActiveOwner(row.owner);
  if (auth.currentUser?.uid !== row.owner) throw new Error('送信するアカウントを確認してください');
  controller.signal.throwIfAborted();
  const response = await fetch(`${base}/v1/projects/${config.projectId}/databases/(default)/documents:commit`, {
    method: 'POST', keepalive: new TextEncoder().encode(body).length < 60 * 1024, signal: controller.signal, headers, body,
  });
  if (response.status === 409 || response.status === 400) {
    // 前の送信が実は届いていた可能性。同じIDのメッセージがあれば、それを送信済みとする。
    const existing = await fetch(`${base}/v1/${conversation}/messages/${row.id}`, { headers, signal: controller.signal });
    if (existing.ok) {
      const found = await existing.json();
      const sentAt = Date.parse(found.fields?.sentAt?.timestampValue || '');
      if (found.fields?.senderId?.stringValue === row.owner && Number.isFinite(sentAt)) return sentAt;
    }
  }
  if (!response.ok) {
    if (response.status === 403) throw new Error('この会話には送信できません');
    const message = '送信を確認できませんでした。接続を確認して再送してください';
    if (response.status === 408 || response.status === 429 || response.status >= 500) throw new Retryable(message);
    throw new Error(message);
  }
  const result = await response.json();
  const at = Date.parse(result.writeResults?.[0]?.transformResults?.[0]?.timestampValue || result.commitTime);
  if (!Number.isFinite(at)) throw new Error('送信時刻を確認できませんでした');
  return at;
  } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
}
