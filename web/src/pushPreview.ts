import { loadCryptoWasm } from './cryptoWasm';
import { checkActiveOwner } from './accountStorage';
import { normaliseCloudPayload } from './cloudPayloadCodec';
import { initializeAuth, indexedDBLocalPersistence } from 'firebase/auth';
import type { FirebaseApp } from 'firebase/app';
import { OlmMachine, UserId, DeviceId, RoomId, DecryptionSettings, TrustRequirement, ShieldStateCode } from '@matrix-org/matrix-sdk-crypto-wasm';
import { openPushKeys, pushSettings } from './pushStorage';
import config from './firebase-config.json';
declare const __CRYPTO_WASM_URL__: string;

export function previewText(value: string, expectedSender?: string): string {
  let normalised: string;
  try { normalised = normaliseCloudPayload(value, expectedSender); } catch { return '新しいメッセージ'; }
  try {
    const content = JSON.parse(normalised);
    if (content.t === 'text') return typeof content.b === 'string' ? content.b.slice(0, 240) : '新しいメッセージ';
    return ({ image: '写真', video: '動画', sticker: 'スタンプ', call: '通話の記録' } as Record<string, string>)[content.t] || '新しいメッセージ';
  } catch { return normalised.slice(0, 240); }
}
export function notificationPreview(app: FirebaseApp) {
  const auth = initializeAuth(app, { persistence: indexedDBLocalPersistence });
  return async (data: Record<string, string>) => {
    await auth.authStateReady();
    const user = auth.currentUser;
    if (!user || (data.recipientId && data.recipientId !== user.uid)) return null;
    try { await checkActiveOwner(user.uid); } catch { return null; }
    const preferences = await pushSettings(user.uid);
    if (preferences?.enabled === false) return null;
    if (data.type === 'call') return '通話の着信です';
    if (!preferences?.showBody || data.showBody === '0') return 'メッセージが届きました';
    const keys = await openPushKeys(user.uid);
    if (!keys || !data.conversationId || !data.senderId) return '新しいメッセージ';
    const base = `https://firestore.googleapis.com/v1/projects/${config.projectId}/databases/(default)/documents`;
    const headers = { Authorization: `Bearer ${await user.getIdToken()}`, 'Content-Type': 'application/json' };
    const path = `conversations/${encodeURIComponent(data.conversationId)}`;
    let document;
    if (data.messageId) {
      const reply = await fetch(`${base}/${path}/messages/${encodeURIComponent(data.messageId)}`, { headers, signal: AbortSignal.timeout(5000) });
      if (!reply.ok) return '新しいメッセージ';
      document = await reply.json();
    } else {
      const reply = await fetch(`${base}/${path}:runQuery`, { method: 'POST', headers, signal: AbortSignal.timeout(5000), body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'messages' }], orderBy: [{ field: { fieldPath: 'sentAt' }, direction: 'DESCENDING' }], limit: 1 } }) });
      if (!reply.ok) return '新しいメッセージ';
      document = (await reply.json()).find((row: { document?: unknown }) => row.document)?.document;
    }
    const fields = document?.fields;
    if (!fields || fields.senderId?.stringValue !== data.senderId || fields.retractedAt) return '新しいメッセージ';
    // ログイン中の受け取り手として、普通の Firestore のルールの下で取得する。
    // 通知のサービスも管理者も、メッセージの文書は開かない。
    if (fields.kind?.stringValue === 'text') return fields.text?.stringValue?.slice(0, 240) || '新しいメッセージ';
    if (fields.kind?.stringValue !== 'enc' || !fields.ciphertext?.stringValue) return '新しいメッセージ';
    await loadCryptoWasm(__CRYPTO_WASM_URL__);
    const machine = await OlmMachine.initialize(new UserId(`@${user.uid}:lowan.local`), new DeviceId('NOTIFICATION'));
    try {
      await machine.importExportedRoomKeys(keys, () => {});
      const event = { type: 'm.room.encrypted', sender: `@${data.senderId}:lowan.local`, event_id: '$rinowa', origin_server_ts: Date.now(), content: JSON.parse(fields.ciphertext.stringValue) };
      const opened = await machine.decryptRoomEvent(JSON.stringify(event), new RoomId(`!${data.conversationId}:lowan.local`), new DecryptionSettings(TrustRequirement.Untrusted));
      // 本体の復号（crypto.ts）と同じく、送信者の食い違いや検証違反の封は通知本文に出さない。
      const shield = opened.shieldState(false);
      try {
        if (shield.code === ShieldStateCode.MismatchedSender || shield.code === ShieldStateCode.VerificationViolation) {
          return '新しいメッセージ';
        }
      } finally {
        shield.free();
      }
      const value = JSON.parse(opened.event).content?.body;
      // 非同期の処理のあとで、ログアウトや設定をもう一度確かめる。
      const latest = await pushSettings(user.uid);
      if (auth.currentUser?.uid !== user.uid || latest?.enabled === false) return null;
      return latest?.showBody && typeof value === 'string' ? previewText(value, data.senderId) : 'メッセージが届きました';
    } finally { machine.close(); }
  };
}
