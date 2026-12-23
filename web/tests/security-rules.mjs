import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, setDoc, updateDoc, deleteDoc, deleteField, serverTimestamp, Timestamp, Bytes } from 'firebase/firestore';
const env = await initializeTestEnvironment({ projectId: 'rinowa-audit-fixture', firestore: {
  host: '127.0.0.1', port: 8080, rules: await readFile('../firestore.rules', 'utf8'),
} });
let checks = 0;
async function allowed(operation) { await assertSucceeds(operation); checks++; }
async function denied(operation) { await assertFails(operation); checks++; }
const context = (uid, provider = 'custom', device = 'SESSION') => env.authenticatedContext(uid, {
  email_verified: true, firebase: { sign_in_provider: provider }, ...(device && { device }),
}).firestore();
try {
  await env.clearFirestore();
  const alice = context('alice'), bob = context('bob'), outsider = context('outsider');
  await env.withSecurityRulesDisabled(admin => Promise.all(['alice', 'bob', 'outsider', 'verified', 'denied'].map(who =>
    setDoc(doc(admin.firestore(), 'users', who, 'trustedDevices', 'SESSION'), { revoked: false }))));
  const profile = { displayName: 'Synthetic', inviteCode: 'SYNTHETIC', createdAt: serverTimestamp() };
  await allowed(setDoc(doc(context('verified'), 'users', 'verified'), profile));
  // どのログイン方法でも、端末の印の無い証明では何もできない。
  for (const [provider, device] of [['google.com'], ['apple.com'], ['oidc.line'], ['password'], ['anonymous'], ['custom', ''], ['custom', 'OTHER']]) {
    const db = context('denied', provider, device);
    await denied(setDoc(doc(db, 'users', 'denied'), profile));
    await denied(getDoc(doc(db, 'users', 'alice')));
  }
  await denied(getDoc(doc(env.unauthenticatedContext().firestore(), 'users', 'alice')));
  await allowed(setDoc(doc(alice, 'users/alice'), profile));
  await denied(setDoc(doc(bob, 'users/alice'), profile));
  await denied(getDocs(collection(alice, 'users')));
  await env.withSecurityRulesDisabled(async admin => {
    const db = admin.firestore();
    await setDoc(doc(db, 'conversations/room'), { type: 'dm', memberIds: ['alice', 'bob'], acceptedBy: ['alice', 'bob'], createdBy: 'alice', lastMessageAt: Timestamp.fromMillis(1) });
    await setDoc(doc(db, 'conversations/room/messages/message'), { senderId: 'alice', kind: 'enc', ciphertext: 'synthetic-ciphertext', reactions: {}, sentAt: Timestamp.fromMillis(2) });
    await setDoc(doc(db, 'conversations/room/calls/call'), { callerId: 'alice', kind: 'audio', state: 'ringing', startedAt: Timestamp.fromMillis(3) });
  });
  for (const path of ['conversations/room', 'conversations/room/messages/message', 'conversations/room/calls/call']) {
    await allowed(getDoc(doc(alice, path))); await allowed(getDoc(doc(bob, path))); await denied(getDoc(doc(outsider, path)));
  }
  await denied(updateDoc(doc(bob, 'conversations/room/messages/message'), { ciphertext: 'tampered' }));
  await allowed(updateDoc(doc(bob, 'conversations/room/messages/message'), { 'reactions.bob': 4 }));
  for (const value of ['👍', -1, 6, { body: 'invalid' }])
    await denied(updateDoc(doc(bob, 'conversations/room/messages/message'), { 'reactions.bob': value }));
  await denied(updateDoc(doc(bob, 'conversations/room/messages/message'), { 'reactions.alice': '👍' }));
  await allowed(updateDoc(doc(alice, 'conversations/room/messages/message'), {
    ciphertext: deleteField(), text: deleteField(), stickerId: deleteField(), mediaThumb: deleteField(),
    retractedAt: serverTimestamp(), retractedSeenBy: [],
  }));
  assert.equal((await getDoc(doc(bob, 'conversations/room/messages/message'))).data().ciphertext, undefined); checks++;
  await denied(updateDoc(doc(alice, 'conversations/room/messages/message'), { ciphertext: 'resurrected' }));
  await denied(updateDoc(doc(bob, 'conversations/room/calls/call'), { state: 'active', answeredBy: 'alice' }));
  await allowed(updateDoc(doc(bob, 'conversations/room/calls/call'), { state: 'active', answeredBy: 'bob' }));
  await allowed(updateDoc(doc(alice, 'conversations/room/calls/call'), { state: 'ended' }));
  await denied(updateDoc(doc(bob, 'conversations/room/calls/call'), { state: 'ringing' }));
  const mailbox = { senderId: 'alice', recipientDeviceId: 'BOB_DEVICE', eventType: 'm.room.encrypted', body: '{}', createdAt: serverTimestamp() };
  await allowed(setDoc(doc(alice, 'users/bob/toDevice/envelope'), mailbox));
  await allowed(getDoc(doc(bob, 'users/bob/toDevice/envelope')));
  await denied(getDoc(doc(outsider, 'users/bob/toDevice/envelope')));
  await denied(updateDoc(doc(alice, 'users/bob/toDevice/envelope'), { body: 'changed' }));
  for (const change of [{ senderId: 'bob' }, { recipientDeviceId: 'x'.repeat(65) }, { extra: 'junk' },
    { body: 'x'.repeat(65537) }, { createdAt: Timestamp.fromMillis(1) }, { eventType: 42 }])
    await denied(setDoc(doc(alice, 'users/bob/toDevice/invalid'), { ...mailbox, ...change }));
  await allowed(deleteDoc(doc(bob, 'users/bob/toDevice/envelope')));
  await allowed(setDoc(doc(alice, 'users/alice/public/photo'), { updatedAt: serverTimestamp() }));
  await denied(deleteDoc(doc(bob, 'users/alice/public/photo')));
  await allowed(deleteDoc(doc(alice, 'users/alice/public/photo')));
  await allowed(setDoc(doc(alice, 'users/alice/settings/history-sync-DEVICE'), { kind: 'history-sync-v1', device: 'DEVICE', request: 'synthetic', curve25519: 'a'.repeat(43), createdAt: serverTimestamp() }));
  await denied(getDoc(doc(bob, 'users/alice/settings/history')));
  await denied(setDoc(doc(bob, 'conversations/room/reads/alice'), { lastReadAt: serverTimestamp() }));
  await allowed(setDoc(doc(bob, 'conversations/room/reads/bob'), { lastReadAt: serverTimestamp() }));
  const message = { senderId: 'alice', kind: 'enc', ciphertext: 'synthetic', reactions: {}, sentAt: serverTimestamp() };
  await allowed(setDoc(doc(alice, 'conversations/room/messages/create'), message));
  for (const change of [{ extra: 'junk' }, { sentAt: Timestamp.fromMillis(1) }, { replyToName: 9 }, { reactions: [] }])
    await denied(setDoc(doc(alice, 'conversations/room/messages/bad-create'), { ...message, ...change }));
  const call = { callerId: 'alice', kind: 'audio', state: 'ringing', startedAt: serverTimestamp() };
  await allowed(setDoc(doc(alice, 'conversations/room/calls/create'), call));
  await denied(setDoc(doc(alice, 'conversations/room/calls/bad'), { ...call, extra: true }));
  await denied(updateDoc(doc(bob, 'conversations/room/calls/create'), { endReason: 'x'.repeat(121) }));
  await allowed(updateDoc(doc(bob, 'conversations/room/calls/create'), { state: 'connecting', answeredBy: 'bob' }));
  await denied(updateDoc(doc(alice, 'conversations/room/calls/create'), { answeredBy: 'alice' }));
  // 鍵を公開できるのは、メールのコードで確認済みの端末だけ。確認済みの記録はサーバーだけが書く。
  const curve = 'abc+def/ghi';
  // SDK が出す形と順序（algorithms, device_id, keys, signatures, user_id）。Rules は形ごと照合する。
  const keys = value => JSON.stringify({ algorithms: ['m.olm.v1.curve25519-aes-sha2', 'm.megolm.v1.aes-sha2'], device_id: 'DEVICE',
    keys: { 'curve25519:DEVICE': value, 'ed25519:DEVICE': 'zzz' },
    signatures: { '@alice:rinowa.local': { 'ed25519:DEVICE': 'sig+/AA' } }, user_id: '@alice:rinowa.local' });
  const device = { deviceId: 'DEVICE', json: keys(curve), updatedAt: serverTimestamp() };
  await denied(setDoc(doc(alice, 'users/alice/cryptoDevices/OTHER'), device));
  await denied(setDoc(doc(alice, 'users/alice/cryptoDevices/DEVICE'), device));
  await denied(setDoc(doc(alice, 'users/alice/trustedDevices/DEVICE'), { curve25519: curve, curvePattern: '.*', verifiedAt: serverTimestamp() }));
  await env.withSecurityRulesDisabled(async admin => setDoc(doc(admin.firestore(), 'users/alice/trustedDevices/DEVICE'), {
    curve25519: curve, curvePattern: 'abc\\+def\\\\?/ghi', ed25519: 'zzz', ed25519Pattern: 'zzz', verifiedAt: Timestamp.fromMillis(5),
  }));
  await allowed(getDoc(doc(alice, 'users/alice/trustedDevices/DEVICE')));
  await denied(getDocs(collection(alice, 'users/alice/trustedDevices')));
  await denied(getDoc(doc(bob, 'users/alice/trustedDevices/DEVICE')));
  await denied(updateDoc(doc(alice, 'users/alice/trustedDevices/DEVICE'), { curve25519: 'attacker' }));
  await denied(deleteDoc(doc(alice, 'users/alice/trustedDevices/DEVICE')));
  await allowed(setDoc(doc(alice, 'users/alice/cryptoDevices/DEVICE'), device));
  await allowed(setDoc(doc(alice, 'users/alice/cryptoDevices/DEVICE'), { ...device, json: keys(curve).replaceAll('/', '\\/') }));
  // 同じ項目を2つ書く手口（先頭におとり、末尾に自分の鍵）は通さない。
  await denied(setDoc(doc(alice, 'users/alice/cryptoDevices/DEVICE'), { ...device,
    json: '{"keys":{"curve25519:DEVICE":"' + curve + '"},' + keys('attacker-key').slice(1) }));
  await denied(setDoc(doc(alice, 'users/alice/cryptoDevices/DEVICE'), { ...device,
    json: keys(curve).slice(0, -1) + ',"keys":{"curve25519:DEVICE":"attacker-key"}}' }));
  await denied(setDoc(doc(alice, 'users/alice/cryptoDevices/DEVICE'), { ...device, json: keys('attacker-key') }));
  await denied(setDoc(doc(alice, 'users/alice/cryptoDevices/DEVICE'), { ...device, json: JSON.stringify({ note: curve }) }));
  await denied(setDoc(doc(alice, 'users/alice/cryptoDevices/DEVICE'), { ...device, json: JSON.stringify({ keys: { 'curve25519:ANOTHER': curve } }) }));
  await denied(setDoc(doc(bob, 'users/alice/cryptoDevices/DEVICE'), device));
  await denied(deleteDoc(doc(bob, 'users/alice/cryptoDevices/DEVICE')));
  // cryptoDevices の削除は未確認端末からの鍵消去を防ぐためサーバー経由のみ。
  await denied(deleteDoc(doc(alice, 'users/alice/cryptoDevices/DEVICE')));
  await allowed(setDoc(doc(bob, 'conversations/room/calls/create/signals/bob'), { sdp: 'synthetic' }));
  await denied(setDoc(doc(alice, 'conversations/room/calls/create/signals/bob'), { sdp: 'forged' }));
  await denied(getDoc(doc(outsider, 'conversations/room/calls/create/signals/bob')));
  // 既存のAndroid/Webが使う各metadataの形を許可し、余分な本文置き場を拒否する。
  const app = doc(alice, 'users/alice/settings/app');
  await allowed(setDoc(app, { hapticsEnabled: true, hapticIntensity: 'Normal', analyticsOptedOut: false, notificationShowsBody: true, updatedAt: serverTimestamp() }));
  for (const change of [{ hapticsEnabled: 'yes' }, { hapticIntensity: 'unknown' }, { notificationShowsBody: 1 }, { body: 'hidden-storage' }, { updatedAt: 1 }]) await denied(updateDoc(app, change));
  const backup = { provider: 'google-drive', email: 'synthetic@example.test', accountId: 'synthetic', setupComplete: false, updatedAt: serverTimestamp() };
  await allowed(setDoc(doc(alice, 'users/alice/settings/backup'), backup));
  for (const change of [{ provider: 'arbitrary' }, { email: 1 }, { accountId: '' }, { setupComplete: 'yes' }, { token: 'forbidden' }]) await denied(setDoc(doc(alice, 'users/alice/settings/backup'), { ...backup, ...change }));
  await denied(setDoc(doc(alice, 'users/alice/settings/arbitrary'), { payload: 'forbidden' }));
  const history = { kind: 'history-sync-v1', device: 'DEVICE', request: 'synthetic', curve25519: 'a'.repeat(43), createdAt: serverTimestamp() };
  for (const change of [{ device: 'OTHER' }, { request: 'x'.repeat(101) }, { curve25519: 'invalid' }, { createdAt: Timestamp.fromMillis(1) }, { keys: 'forbidden' }]) await denied(setDoc(doc(alice, 'users/alice/settings/history-sync-DEVICE'), { ...history, ...change }));
  const registration = { fcmToken: 'synthetic', platform: 'android', osApiLevel: 26, updatedAt: serverTimestamp() };
  await allowed(setDoc(doc(alice, 'users/alice/devices/DEVICE'), registration));
  await allowed(getDoc(doc(alice, 'users/alice/devices/DEVICE')));
  await denied(getDocs(collection(alice, 'users/alice/devices')));
  await denied(deleteDoc(doc(alice, 'users/alice/devices/DEVICE')));
  await denied(getDoc(doc(bob, 'users/alice/devices/DEVICE')));
  for (const change of [{ fcmToken: '' }, { platform: 'other' }, { osApiLevel: '26' }, { osApiLevel: 25 }, { body: 'forbidden' }]) await denied(setDoc(doc(alice, 'users/alice/devices/DEVICE'), { ...registration, ...change }));
  await allowed(setDoc(doc(alice, 'users/alice/stickerLibrary/owned'), { ownedStickerIds: ['synthetic'], favoriteStickerIds: [], recentStickerIds: [], updatedAt: serverTimestamp() }));
  for (const change of [{ ownedStickerIds: Array(501).fill('x') }, { recentStickerIds: Array(31).fill('x') }, { favoriteStickerIds: ['x'.repeat(64001)] }, { bytes: 'forbidden' }]) await denied(updateDoc(doc(alice, 'users/alice/stickerLibrary/owned'), change));
  const sticker = { ownerId: 'alice', bytes: Bytes.fromUint8Array(new Uint8Array([1])), contentHash: 'a'.repeat(64), widthPx: 512, heightPx: 512, format: 'Png', createdAt: serverTimestamp() };
  await allowed(setDoc(doc(alice, 'stickers/valid'), sticker));
  for (const change of [{ widthPx: 0 }, { heightPx: -1 }, { contentHash: 'invalid' }, { format: 'other' }, { extra: 'forbidden' }]) await denied(setDoc(doc(alice, 'stickers/bad'), { ...sticker, ...change }));
  const ownSignal = doc(bob, 'conversations/room/calls/create/signals/bob');
  const candidate = { candidate: 'synthetic-ciphertext', sdpMid: '0', sdpMLineIndex: 0 };
  await allowed(setDoc(ownSignal, { sdpType: 'offer', sdp: 'synthetic', cameraOn: false, screenSharing: true, candidates: [candidate] }));
  await allowed(updateDoc(ownSignal, { candidates: [candidate, { ...candidate, candidate: 'second' }] }));
  for (const change of [{ candidates: [{ ...candidate, candidate: 'replacement' }] }, { candidates: [candidate, { ...candidate, candidate: 'second' }, { ...candidate, sdpMLineIndex: '0' }] }, { candidates: Array(257).fill(candidate) }, { sdp: 'x'.repeat(262145) }, { cameraOn: 'yes' }, { sdpType: 'bogus' }, { body: 'forbidden' }]) await denied(updateDoc(ownSignal, change));
  await env.withSecurityRulesDisabled(async admin => updateDoc(doc(admin.firestore(), 'users/alice/trustedDevices/DEVICE'), { revoked: true }));
  await denied(setDoc(doc(alice, 'users/alice/cryptoDevices/DEVICE'), device));
  // 2026-12-13 追加防御: ed25519 固定、updatedAt・lastMessageAt・異種項目密輸の拒否。
  await env.withSecurityRulesDisabled(async admin => setDoc(doc(admin.firestore(), 'users/alice/trustedDevices/PINNED'), {
    curve25519: curve, curvePattern: 'abc\\+def\\\\?/ghi',
    ed25519: 'ed+key/123', ed25519Pattern: 'ed\\+key\\\\?/123',
    verifiedAt: Timestamp.fromMillis(5), revoked: false,
  }));
  const pinnedKeys = ed => JSON.stringify({ algorithms: ['m.olm.v1.curve25519-aes-sha2', 'm.megolm.v1.aes-sha2'], device_id: 'PINNED',
    keys: { 'curve25519:PINNED': curve, 'ed25519:PINNED': ed },
    signatures: { '@alice:rinowa.local': { 'ed25519:PINNED': 'sig+/AA' } }, user_id: '@alice:rinowa.local' });
  await allowed(setDoc(doc(alice, 'users/alice/cryptoDevices/PINNED'), { deviceId: 'PINNED', json: pinnedKeys('ed+key/123'), updatedAt: serverTimestamp() }));
  await denied(setDoc(doc(alice, 'users/alice/cryptoDevices/PINNED'), { deviceId: 'PINNED', json: pinnedKeys('attacker'), updatedAt: serverTimestamp() }));
  await denied(setDoc(doc(alice, 'users/alice/cryptoDevices/PINNED'), { deviceId: 'PINNED', json: pinnedKeys('ed+key/123'), updatedAt: 'smuggled' }));
  await denied(setDoc(doc(alice, 'users/alice/public/photo'), { updatedAt: 'smuggled' }));
  await denied(setDoc(doc(alice, 'users/alice/public/other'), { updatedAt: serverTimestamp() }));
  await denied(getDocs(collection(bob, 'users/alice/public')));
  await denied(updateDoc(doc(bob, 'conversations/room'), { lastMessageAt: Timestamp.fromMillis(9999999999999) }));
  await denied(updateDoc(doc(bob, 'conversations/room'), { updatedAt: 'smuggled' }));
  await denied(setDoc(doc(alice, 'conversations/room/messages/smuggle'), { senderId: 'alice', kind: 'text', text: 'hi', ciphertext: 'X'.repeat(1000), reactions: {}, sentAt: serverTimestamp() }));
  // 匿名フィードバック: 投稿 ID ごとの SHA-256 ハッシュのみ許可し、生の uid は拒否する。
  const fbAuthor = createHash('sha256').update('rinowa-feedback-author-v1:fb_sec:alice').digest('hex');
  const fbVote = createHash('sha256').update('rinowa-feedback-vote-v1:fb_sec:bob').digest('hex');
  await denied(setDoc(doc(alice, 'feedback/fb_sec'), { authorId: 'alice', title: 'raw', body: '', category: 'ui', createdAt: serverTimestamp() }));
  await allowed(setDoc(doc(alice, 'feedback/fb_sec'), { authorHash: fbAuthor, title: 'anon', body: 'ok', category: 'ui', createdAt: serverTimestamp() }));
  await denied(setDoc(doc(bob, 'feedback/fb_sec/votes/bob'), { createdAt: serverTimestamp() }));
  await allowed(setDoc(doc(bob, 'feedback/fb_sec/votes/' + fbVote), { createdAt: serverTimestamp() }));
  await denied(deleteDoc(doc(bob, 'feedback/fb_sec')));
  await allowed(deleteDoc(doc(alice, 'feedback/fb_sec')));
  // 会話の参加者は、利用者IDの形だけ。混ぜ物があると、受け取った全員の一覧が壊れる。
  const chat = members => ({ type: members.length > 2 ? 'group' : 'direct', title: null, memberIds: members, acceptedBy: ['alice'],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(), lastMessageAt: serverTimestamp(), lastMessage: null });
  await allowed(setDoc(doc(alice, 'conversations/shape-ok'), chat(['alice', 'bob'])));
  await allowed(setDoc(doc(alice, 'conversations/shape-group'), chat(['alice', 'bob', 'Carol_2-x'])));
  for (const members of [['alice', 'a/b'], ['alice', ''], ['alice', 'bob,carol'], ['alice', 'x'.repeat(129)], ['alice', 'bob', '..']])
    await denied(setDoc(doc(alice, 'conversations/shape-bad'), chat(members)));
  // 一覧の1行は伏せ字だけ。平文を書けると、送っていない文を本人の名で並べられる。
  const line = { preview: '🔒 メッセージ', senderId: 'alice', kind: 'enc', sentAt: serverTimestamp() };
  await allowed(updateDoc(doc(alice, 'conversations/shape-ok'), { lastMessage: line, lastMessageAt: serverTimestamp(), updatedAt: serverTimestamp() }));
  await denied(updateDoc(doc(alice, 'conversations/shape-ok'), { lastMessage: { ...line, preview: '平文' } }));
  await denied(updateDoc(doc(alice, 'conversations/shape-ok'), { lastMessage: { ...line, kind: 'text' } }));
  // 招待コードは8文字の決まった文字だけ。
  await allowed(setDoc(doc(alice, 'inviteCodes/ABCD2345'), { uid: 'alice', createdAt: serverTimestamp() }));
  for (const code of ['ABCD234', 'ABCD23456', 'abcd2345', 'ABCDI345', 'ABCDO345', 'ABCD1345', 'ABCD0345'])
    await denied(setDoc(doc(alice, 'inviteCodes/' + code), { uid: 'alice', createdAt: serverTimestamp() }));
  console.log(`PASS: ${checks} Firestore provider, membership, retraction, call, mailbox and local-owner authorization checks.`);
} finally { await env.cleanup(); }
