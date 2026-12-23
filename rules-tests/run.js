/**
 * firestore.rules の、実行できる証明。
 *
 * docs/ROADMAP.md は Prototype 1 の完了条件として2つを必須にしている:
 *
 *   - 会話参加者以外が本文を読めないこと
 *   - 管理者アカウントに本文への特権的読み取り経路が存在しないこと
 *
 * 「正しそうに見える」ルールファイルは、どちらの証拠にもならない。ここでは本物の
 * ルールを本物の Firestore エミュレータに当てて確かめる。
 *
 * 実行:  npm test  （rules-tests/ の中で）
 */

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import {
  Bytes,
  Timestamp,
  serverTimestamp,
  deleteField,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  addDoc,
  getDocs,
  query,
  where,
  setLogLevel,
} from 'firebase/firestore';

setLogLevel('error');

const ALICE = 'uid_alice';
const BOB = 'uid_bob';
const MALLORY = 'uid_mallory';
const feedbackAuthorHash = (id, uid) =>
  createHash('sha256').update(`rinowa-feedback-author-v1:${id}:${uid}`).digest('hex');
const feedbackVoteHash = (id, uid) =>
  createHash('sha256').update(`rinowa-feedback-vote-v1:${id}:${uid}`).digest('hex');
const CONVERSATION = 'conv_alice_bob';
// 脱退は会話の状態を変えてしまうので、そのための会話を分けて持つ。
const LEAVING = 'conv_leaving';
const LEAVING2 = 'conv_leaving_2';

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed++;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${error.message}`);
  }
}

const testEnv = await initializeTestEnvironment({
  projectId: 'echo-rules-test',
  firestore: {
    rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'),
  },
});

await testEnv.clearFirestore();

// 準備は admin で書く（ルールを迂回する）。ルールが何を許すかに関係なく、
// 前提データが存在するように。
await testEnv.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();
  await setDoc(doc(db, 'users', ALICE), {
    displayName: 'Alice',
    photoUrl: null,
    inviteCode: 'AAAA1111',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await setDoc(doc(db, 'users', BOB), {
    displayName: 'Bob',
    photoUrl: null,
    inviteCode: 'BBBB2222',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await setDoc(doc(db, 'inviteCodes', 'BBBB2222'), { uid: BOB, createdAt: serverTimestamp() });
  await setDoc(doc(db, 'conversations', CONVERSATION), {
    type: 'direct',
    title: null,
    memberIds: [ALICE, BOB],
    acceptedBy: [ALICE],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    lastMessageAt: serverTimestamp(),
    lastMessage: null,
  });
  for (const id of [LEAVING, LEAVING2]) {
    await setDoc(doc(db, 'conversations', id), {
      type: 'direct',
      title: null,
      memberIds: [ALICE, BOB],
      acceptedBy: [ALICE, BOB],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastMessageAt: serverTimestamp(),
      lastMessage: null,
    });
  }
  await setDoc(doc(db, 'conversations', CONVERSATION, 'messages', 'msg1'), {
    senderId: ALICE,
    kind: 'text',
    text: 'これは本文です',
    sentAt: serverTimestamp(),
    reactions: {},
  });
  await setDoc(doc(db, 'appReleases', 'web'), { version: '3.0.7', revision: 'a'.repeat(20) });
});

// 確認済みの端末の証明。サーバーが端末の印を入れて渡したもの。
const claims = {device: 'SESSION', firebase: {sign_in_provider: 'custom'}};
const seedSessions = () => testEnv.withSecurityRulesDisabled((ctx) =>
  Promise.all([ALICE, BOB, MALLORY, 'uid_fake_admin'].map((who) =>
    setDoc(doc(ctx.firestore(), 'users', who, 'trustedDevices', 'SESSION'), { revoked: false }))));
await seedSessions();
const alice = testEnv.authenticatedContext(ALICE, claims).firestore();
const bob = testEnv.authenticatedContext(BOB, claims).firestore();
const mallory = testEnv.authenticatedContext(MALLORY, claims).firestore();
const anonymous = testEnv.unauthenticatedContext().firestore();
const unverified = testEnv.authenticatedContext(ALICE, { email_verified: false, firebase: { sign_in_provider: 'password' } }).firestore();
const verified = testEnv.authenticatedContext(ALICE, { email_verified: true, firebase: { sign_in_provider: 'password' } }).firestore();
await check('signed-out can read the public Web release metadata', () => assertSucceeds(getDoc(doc(anonymous, 'appReleases', 'web'))));
await check('unverified can read the public Web release metadata', () => assertSucceeds(getDoc(doc(unverified, 'appReleases', 'web'))));
await check('client cannot publish a Web release', () => assertFails(setDoc(doc(alice, 'appReleases', 'web'), { version: '99.0.0', revision: 'b'.repeat(20) })));
await check('signed-out cannot overwrite or delete a Web release', async () => { await assertFails(setDoc(doc(anonymous, 'appReleases', 'web'), { version: '99.0.0' })); await assertFails(deleteDoc(doc(anonymous, 'appReleases', 'web'))); });
await check('release collection cannot be listed or other release documents read', async () => { await assertFails(getDocs(collection(anonymous, 'appReleases'))); await assertFails(getDoc(doc(alice, 'appReleases', 'other'))); });
await check('unverified password account cannot read its own conversation', () => assertFails(getDoc(doc(unverified, 'conversations', CONVERSATION, 'messages', 'msg1'))));
await check('unverified password account cannot write its profile', () => assertFails(updateDoc(doc(unverified, 'users', ALICE), { displayName: 'not verified' })));
await check('unverified password account cannot write backup settings', () => assertFails(setDoc(doc(unverified, 'users', ALICE, 'settings', 'backup'), { provider: 'google-drive', email: 'test@example.test', accountId: 'synthetic' })));

console.log('\nDEVICE PROOF');
// パスワードを知っているだけの人。アカウントは合っているが、メールの確認を通っていない。
await check('a password sign-in cannot read, leave, retract, empty the mailbox or delete the profile', async () => {
  const room = doc(verified, 'conversations', CONVERSATION);
  await assertFails(getDoc(room));
  await assertFails(getDocs(query(collection(verified, 'conversations'), where('memberIds', 'array-contains', ALICE))));
  await assertFails(updateDoc(room, { memberIds: [BOB], updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(room, 'messages', 'msg1'), { retractedAt: serverTimestamp(), retractedSeenBy: [], text: deleteField() }));
  await assertFails(deleteDoc(doc(room, 'messages', 'msg1')));
  await assertFails(getDocs(collection(verified, 'users', ALICE, 'toDevice')));
  await assertFails(deleteDoc(doc(verified, 'users', ALICE)));
  await assertFails(getDoc(doc(verified, 'users', ALICE, 'settings', 'app')));
});
const session = (token) => testEnv.authenticatedContext(ALICE, token).firestore();
await check('only a server-issued proof naming a known, unrevoked device is accepted', async () => {
  const read = (db) => getDoc(doc(db, 'conversations', CONVERSATION));
  await assertSucceeds(read(session(claims)));
  await assertFails(read(session({ firebase: { sign_in_provider: 'custom' } })));
  await assertFails(read(session({ ...claims, device: 'UNKNOWN' })));
  await assertFails(read(session({ ...claims, device: 5 })));
  await assertFails(read(session({ device: 'SESSION', email_verified: true, firebase: { sign_in_provider: 'password' } })));
});
await check('revoking a device stops it at once, and it can still see why', async () => {
  const mark = (revoked) => testEnv.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'users', ALICE, 'trustedDevices', 'LOST'), { revoked }));
  const lost = session({ ...claims, device: 'LOST' });
  await mark(false);
  await assertSucceeds(getDoc(doc(lost, 'conversations', CONVERSATION)));
  await mark(true);
  await assertFails(getDoc(doc(lost, 'conversations', CONVERSATION)));
  await assertSucceeds(getDoc(doc(lost, 'users', ALICE, 'trustedDevices', 'LOST')));
  await assertFails(getDoc(doc(lost, 'users', BOB, 'trustedDevices', 'SESSION')));
});
await check('the pinned mail address is hidden from every client', async () => {
  await assertFails(getDoc(doc(alice, 'users', ALICE, 'guard', 'email')));
  await assertFails(setDoc(doc(alice, 'users', ALICE, 'guard', 'email'), { address: 'x@example.test' }));
});

console.log('\nMESSAGE BODIES');

console.log('\nMONOTONIC READ RECEIPTS');
const aliceReceipt = doc(alice, 'conversations', CONVERSATION, 'reads', ALICE);
await check('own receipt can be created with a timestamp', () => assertSucceeds(setDoc(aliceReceipt, { lastReadAt: Timestamp.fromMillis(1000) })));
await check('receipt can advance without a transaction', () => assertSucceeds(setDoc(aliceReceipt, { lastReadAt: Timestamp.fromMillis(2000) })));
await check('equal receipts are idempotent', () => assertSucceeds(setDoc(aliceReceipt, { lastReadAt: Timestamp.fromMillis(2000) })));
await check('stale concurrent device cannot regress receipt', () => assertFails(setDoc(aliceReceipt, { lastReadAt: Timestamp.fromMillis(1000) })));
await check('participant can read but cannot forge another user receipt', async () => {
  await assertSucceeds(getDoc(doc(bob, 'conversations', CONVERSATION, 'reads', ALICE)));
  await assertFails(setDoc(doc(bob, 'conversations', CONVERSATION, 'reads', ALICE), { lastReadAt: Timestamp.fromMillis(3000) }));
});
await check('outsider cannot read or write a receipt', async () => {
  await assertFails(getDoc(doc(mallory, 'conversations', CONVERSATION, 'reads', ALICE)));
  await assertFails(setDoc(doc(mallory, 'conversations', CONVERSATION, 'reads', MALLORY), { lastReadAt: Timestamp.fromMillis(3000) }));
});
await check('receipt rejects missing timestamp, wrong type, and arbitrary fields', async () => {
  await assertFails(setDoc(aliceReceipt, {}));
  await assertFails(setDoc(aliceReceipt, { lastReadAt: 3000 }));
  await assertFails(setDoc(aliceReceipt, { lastReadAt: Timestamp.fromMillis(3000), extra: true }));
});
await check('legacy server timestamp receipt remains compatible', () => assertSucceeds(setDoc(aliceReceipt, { lastReadAt: serverTimestamp() })));
await check('own receipt can be erased during account deletion', () => assertSucceeds(deleteDoc(aliceReceipt)));

await check('participant can read a message', () =>
  assertSucceeds(getDoc(doc(bob, 'conversations', CONVERSATION, 'messages', 'msg1'))));

await check('NON-participant cannot read a message', () =>
  assertFails(getDoc(doc(mallory, 'conversations', CONVERSATION, 'messages', 'msg1'))));

await check('signed-out cannot read a message', () =>
  assertFails(getDoc(doc(anonymous, 'conversations', CONVERSATION, 'messages', 'msg1'))));

await check('NON-participant cannot list the thread', () =>
  assertFails(getDocs(collection(mallory, 'conversations', CONVERSATION, 'messages'))));

await check('NON-participant cannot read the conversation itself', () =>
  assertFails(getDoc(doc(mallory, 'conversations', CONVERSATION))));

await check('NON-participant cannot write into the conversation', () =>
  assertFails(addDoc(collection(mallory, 'conversations', CONVERSATION, 'messages'), {
    senderId: MALLORY,
    kind: 'text',
    text: 'intrusion',
    sentAt: serverTimestamp(),
    reactions: {},
  })));

console.log('\nNO ADMIN BACK DOOR');

// staff のクレームも、admin の uid も、それを認める規則も無い。管理者を名乗る
// トークンも、結局はサインインした他人でしかない。
const fakeAdmin = testEnv
  .authenticatedContext('uid_fake_admin', { ...claims, admin: true, staff: true, role: 'support' })
  .firestore();

await check('a token claiming admin cannot read a message', () =>
  assertFails(getDoc(doc(fakeAdmin, 'conversations', CONVERSATION, 'messages', 'msg1'))));

await check('a token claiming admin cannot list conversations', () =>
  assertFails(getDocs(collection(fakeAdmin, 'conversations'))));

console.log('\nMESSAGES ARE WRITE-ONCE');

await check('sender cannot edit the text after sending', () =>
  assertFails(updateDoc(doc(alice, 'conversations', CONVERSATION, 'messages', 'msg1'), {
    text: 'rewritten',
  })));

await check('participant can add their own reaction', () =>
  assertSucceeds(updateDoc(doc(bob, 'conversations', CONVERSATION, 'messages', 'msg1'), {
    [`reactions.${BOB}`]: 2,
  })));

await check("participant cannot write somebody else's reaction", () =>
  assertFails(updateDoc(doc(bob, 'conversations', CONVERSATION, 'messages', 'msg1'), {
    [`reactions.${ALICE}`]: 3,
  })));

await check('cannot send a message as somebody else', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'), {
    senderId: BOB,
    kind: 'text',
    text: 'forged',
    sentAt: serverTimestamp(),
    reactions: {},
  })));

await check('cannot send a body over the length limit', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'), {
    senderId: ALICE,
    kind: 'text',
    text: 'x'.repeat(4001),
    sentAt: serverTimestamp(),
    reactions: {},
  })));

console.log('\nPHOTOS');

// 写真のメッセージは id と形と、ドキュメントに入る大きさのサムネイルを持つ。
// そのサムネイルが、Firestore の中で画像の中身が許される*唯一の*場所なので、
// 大きさの上限が防御のすべてになる。上限が無ければ、その項目は、完全な画像でも
// 何でもメッセージに押し込める穴になる。docs/MEDIA_ARCHITECTURE.md §4。

const HASH = 'a'.repeat(64);
const photo = (overrides = {}) => ({
  senderId: ALICE,
  kind: 'image',
  mediaId: HASH,
  mediaW: 2048,
  mediaH: 1536,
  mediaBytes: 412000,
  mediaThumb: Bytes.fromUint8Array(new Uint8Array(4096)),
  sentAt: serverTimestamp(),
  reactions: {},
  ...overrides,
});

// 新規はどれも enc だけなので、平文の写真は形が正しくても作れない。
await check('a new plaintext photo is refused even when well formed', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'), photo())));

await check('cannot push a whole image through the thumbnail field', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    photo({ mediaThumb: Bytes.fromUint8Array(new Uint8Array(8193)) }))));

await check('a photo id must be a content hash', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    photo({ mediaId: 'not-a-hash' }))));

await check('a photo must declare its shape', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    photo({ mediaW: 0 }))));

await check('a thumbnail must be bytes, not a string pretending to be one', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    photo({ mediaThumb: 'pretend' }))));

await check('cannot send a photo as somebody else', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    photo({ senderId: BOB }))));

// ---------------------------------------------------------------------------------
// 通話の記録。
//
// 通話はスレッドに1行残す。本文は持たず、enum 2つと時間だけ。ここのルールは、
// それをそのまま保つことと、時間が人間が実際に話しうる数であることについて。
// 上限が無ければ記録は記録でなくなり、主張になる（1兆秒の通話を書けてしまう）。

const call = (overrides = {}) => ({
  senderId: ALICE,
  kind: 'call',
  callKind: 'audio',
  callOutcome: 'completed',
  callSeconds: 192,
  sentAt: serverTimestamp(),
  reactions: {},
  ...overrides,
});

await check('a new plaintext call record is refused even when well formed', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'), call())));

await check('a call record cannot claim an impossible duration', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    call({ callSeconds: 999999999 }))));

await check('a call record cannot have a negative duration', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    call({ callSeconds: -1 }))));

await check('a call record cannot invent an outcome', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    call({ callOutcome: 'answered-by-the-fbi' }))));

await check('a call record cannot invent a kind', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    call({ callKind: 'hologram' }))));

await check('a call record cannot smuggle a body through the duration field', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    call({ callSeconds: 'we talked about the surprise party' }))));

await check('cannot write a call record as somebody else', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    call({ senderId: BOB }))));

// ---------------------------------------------------------------------------------
// 暗号化されたメッセージ。
//
// このテストは薄く見えるが、それが要点。**ルールはもう本文を検査できない。**
// Megolm の暗号文で、鍵は参加者の端末にしか無い。以前ここで守っていたこと
// （本文の長さ制限、サムネイル項目に画像を入れさせない）は、いまは「鍵の無い者には
// そもそも読めない」という事実が守っている。
//
// 残っているのは、形を悪用させないこと。暗号文は文字列であること、空でないこと、
// 上限があること。検査できないことは、無制限にしてよい理由にはならない。

const enc = (overrides = {}) => ({
  senderId: ALICE,
  kind: 'enc',
  ciphertext: '{"algorithm":"m.megolm.v1.aes-sha2","ciphertext":"AwgAEn..."}',
  sentAt: serverTimestamp(),
  reactions: {},
  ...overrides,
});

await check('can send an encrypted message', () =>
  assertSucceeds(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'), enc())));

await check('an encrypted message cannot be empty', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    enc({ ciphertext: '' }))));

await check('an encrypted message has a ceiling', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    enc({ ciphertext: 'x'.repeat(65537) }))));

await check('a ciphertext must be a string, not bytes smuggled in', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    enc({ ciphertext: Bytes.fromUint8Array(new Uint8Array(64)) }))));

await check('cannot send an encrypted message as somebody else', () =>
  assertFails(addDoc(collection(alice, 'conversations', CONVERSATION, 'messages'),
    enc({ senderId: BOB }))));

await check('a non-member cannot read an encrypted message', async () => {
  let id;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const ref = await addDoc(
      collection(ctx.firestore(), 'conversations', CONVERSATION, 'messages'), enc());
    id = ref.id;
  });
  // Carol はどの会話にもいない。暗号文を得ても彼女には無意味だが、
  // ここで確かめるのは、そもそも集められないこと。
  await assertFails(getDoc(doc(mallory, 'conversations', CONVERSATION, 'messages', id)));
});


// ---------------------------------------------------------------------------------
// E2EE の鍵の運搬層。
//
// 暗号そのものは Rust のライブラリが持ちます。ここで守るのは「誰が何を読めるか」で、
// それは規則にしか書けません。E2EE を入れても、鍵の置き場所を間違えれば同じことです。
//
// 3つのコレクションで、読める範囲が全部違います。そこが要点です。

await check('anybody signed in can read a device identity key', () =>
  assertSucceeds(getDoc(doc(bob, 'users', ALICE, 'cryptoDevices', 'DEV1'))));

await check('cannot publish a device identity key as somebody else', () =>
  assertFails(setDoc(doc(bob, 'users', ALICE, 'cryptoDevices', 'DEV1'), {
    deviceId: 'DEV1',
    json: '{"user_id":"@a:lowan.local"}',
    updatedAt: serverTimestamp(),
  })));

// 鍵を公開できるのは、メールのコードで確認済みの端末だけ。確認済みの記録はサーバーだけが書く。
// SDK が出す形（項目の順序もそのまま）。署名の値や ed25519 の鍵は、検査に関係しないので適当な base64。
const deviceJson = (curve, { device = 'DEV1', ed = 'zzz', sig = 'sig+/AA', escapeSlash = false } = {}) => {
  const text = `{"algorithms":["m.olm.v1.curve25519-aes-sha2","m.megolm.v1.aes-sha2"],"device_id":"${device}",` +
    `"keys":{"curve25519:${device}":"${curve}","ed25519:${device}":"${ed}"},` +
    `"signatures":{"@a:lowan.local":{"ed25519:${device}":"${sig}"}},"user_id":"@a:lowan.local"}`;
  // Android の JSONObject は「/」を「\/」と書く。
  return escapeSlash ? text.replaceAll('/', '\\/') : text;
};
const DEV1_JSON = deviceJson('abc+def/ghi');
await check('an unverified device cannot publish its identity key', () =>
  assertFails(setDoc(doc(alice, 'users', ALICE, 'cryptoDevices', 'DEV1'), {
    deviceId: 'DEV1', json: DEV1_JSON, updatedAt: serverTimestamp(),
  })));

await check('a device cannot mark itself verified', () =>
  assertFails(setDoc(doc(alice, 'users', ALICE, 'trustedDevices', 'DEV1'), {
    curve25519: 'abc+def/ghi', curvePattern: '.*', verifiedAt: serverTimestamp(),
  })));

await testEnv.withSecurityRulesDisabled(async (ctx) => {
  await setDoc(doc(ctx.firestore(), 'users', ALICE, 'trustedDevices', 'DEV1'), {
    curve25519: 'abc+def/ghi', curvePattern: 'abc\\+def\\\\?/ghi', ed25519: 'zzz', ed25519Pattern: 'zzz', verifiedAt: Timestamp.fromMillis(5),
  });
});

await check('a verified device can publish its own identity key', () =>
  assertSucceeds(setDoc(doc(alice, 'users', ALICE, 'cryptoDevices', 'DEV1'), {
    deviceId: 'DEV1', json: DEV1_JSON, updatedAt: serverTimestamp(),
  })));

await check("a verified device id cannot carry somebody else's key", () =>
  assertFails(setDoc(doc(alice, 'users', ALICE, 'cryptoDevices', 'DEV1'), {
    deviceId: 'DEV1', json: deviceJson('attacker'), updatedAt: serverTimestamp(),
  })));

// 同じ名前の項目を2つ書くと、Rules は先頭を、JSON.parse と暗号の部品は末尾を読む。
// 確認済みの鍵を先頭に置いた「おとり」を付けて、後ろに自分の鍵を置く手口を通さない。
await check('a decoy keys object before the real one is rejected', () =>
  assertFails(setDoc(doc(alice, 'users', ALICE, 'cryptoDevices', 'DEV1'), {
    deviceId: 'DEV1', json: '{"keys":{"curve25519:DEV1":"abc+def/ghi"},' + deviceJson('attacker').slice(1), updatedAt: serverTimestamp(),
  })));
await check('a decoy keys object after the real one is rejected', () =>
  assertFails(setDoc(doc(alice, 'users', ALICE, 'cryptoDevices', 'DEV1'), {
    deviceId: 'DEV1', json: DEV1_JSON.slice(0, -1) + ',"keys":{"curve25519:DEV1":"attacker"}}', updatedAt: serverTimestamp(),
  })));
await check('the pinned key text hidden inside another field is rejected', () =>
  assertFails(setDoc(doc(alice, 'users', ALICE, 'cryptoDevices', 'DEV1'), {
    deviceId: 'DEV1', json: deviceJson('attacker', { sig: 'abc+def/ghi' }).replace('"user_id"', '"note":"curve25519:DEV1:abc+def/ghi","user_id"'), updatedAt: serverTimestamp(),
  })));
await check('a key bundle written the way Android writes it (escaped slash) is accepted', () =>
  assertSucceeds(setDoc(doc(alice, 'users', ALICE, 'cryptoDevices', 'DEV1'), {
    deviceId: 'DEV1', json: deviceJson('abc+def/ghi', { escapeSlash: true }), updatedAt: serverTimestamp(),
  })));
await check('a key bundle for a different device id is rejected', () =>
  assertFails(setDoc(doc(alice, 'users', ALICE, 'cryptoDevices', 'DEV1'), {
    deviceId: 'DEV1', json: deviceJson('abc+def/ghi', { device: 'DEV2' }), updatedAt: serverTimestamp(),
  })));

// FCM トークンの devices/ と混ぜていないことの確認。あちらは他人から読めてはいけない。
await check('the FCM device list stays unreadable by others', () =>
  assertFails(getDoc(doc(bob, 'users', ALICE, 'devices', 'DEV1'))));

// ワンタイム鍵は、相手が取って消す。サーバの仲介が無いのでそうするしかない。
// 置き場所は端末の下（E2EE KEYS の節を参照）。
await check('a peer can claim a one-time key', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(
      doc(ctx.firestore(), 'users', ALICE, 'cryptoDevices', 'DEV1', 'oneTimeKeys', 'OTK1'),
      { json: '{}' },
    );
  });
  const key = doc(bob, 'users', ALICE, 'cryptoDevices', 'DEV1', 'oneTimeKeys', 'OTK1');
  await assertSucceeds(getDoc(key));
  await assertSucceeds(deleteDoc(key));
});

await check("cannot plant a one-time key in somebody else's account", () =>
  assertFails(setDoc(
    doc(bob, 'users', ALICE, 'cryptoDevices', 'DEV1', 'oneTimeKeys', 'OTK2'),
    { json: '{}' },
  )));

// to-device は郵便受け。投函はできる、覗くのは本人だけ。
await check('can post an encrypted to-device message to somebody', () =>
  assertSucceeds(setDoc(doc(bob, 'users', ALICE, 'toDevice', 'EV1'), {
    senderId: BOB,
    body: '{"algorithm":"m.olm.v1.curve25519-aes-sha2","ciphertext":{}}', eventType: 'm.room.encrypted', createdAt: serverTimestamp(),
  })));

// 受け取った側が読めない本文を、他人が好きなだけ置けてはいけない（消されずに溜まる）。
await check('a to-device body that is not a JSON object is rejected', async () => {
  for (const body of ['{', 'ciphertext', '[]', '']) {
    await assertFails(setDoc(doc(bob, 'users', ALICE, 'toDevice', 'EV_BAD'), {
      senderId: BOB, body, eventType: 'm.room.encrypted', createdAt: serverTimestamp(),
    }));
  }
});
await check('a to-device event type must look like a Matrix event type', () =>
  assertFails(setDoc(doc(bob, 'users', ALICE, 'toDevice', 'EV_TYPE'), {
    senderId: BOB, body: '{}', eventType: 'x'.repeat(100), createdAt: serverTimestamp(),
  })));

await check('cannot post as somebody else', () =>
  assertFails(setDoc(doc(bob, 'users', ALICE, 'toDevice', 'EV2'), {
    senderId: ALICE,
    body: '{}', eventType: 'm.room.encrypted', createdAt: serverTimestamp(),
  })));

// 送った本人は、自分が投函したものを読み返せる。端末が自分の配達を確認する方法で、
// 自分が書いたもの以外は何も見えない。他人の受信箱の中身は、その人のもの。
await check('the sender can read back the event they posted', () =>
  assertSucceeds(getDoc(doc(bob, 'users', ALICE, 'toDevice', 'EV1'))));

await check('cannot read an event somebody else posted to a mailbox', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users', ALICE, 'toDevice', 'EV_OTHER'), {
      senderId: MALLORY,
      body: 'not yours',
    });
  });
  await assertFails(getDoc(doc(bob, 'users', ALICE, 'toDevice', 'EV_OTHER')));
});

await check('can read your own to-device mailbox', () =>
  assertSucceeds(getDoc(doc(alice, 'users', ALICE, 'toDevice', 'EV1'))));

await check('a posted to-device message cannot be rewritten afterwards', () =>
  assertFails(setDoc(doc(bob, 'users', ALICE, 'toDevice', 'EV1'), {
    senderId: BOB,
    body: '{"swapped":true}',
  })));

// 鍵配布の本文に本文を積めないこと。上限が無ければここが抜け道になる。
await check('a to-device body has a ceiling', () =>
  assertFails(setDoc(doc(bob, 'users', ALICE, 'toDevice', 'EV3'), {
    senderId: BOB,
    body: '{' + 'x'.repeat(65537) + '}',
  })));


// 写真の取り消しは、サムネイルも一緒に持っていく必要がある。残すと「取り消しました」と
// 言いながら写真が見えたままになり、取り消しを用意しないより悪い。
await testEnv.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();
  await setDoc(doc(db, 'conversations', CONVERSATION, 'messages', 'photo1'), photo());
  await setDoc(doc(db, 'conversations', CONVERSATION, 'messages', 'photo2'), photo());
});

await check('the sender can withdraw a photo, and the thumbnail goes with it', () =>
  assertSucceeds(updateDoc(doc(alice, 'conversations', CONVERSATION, 'messages', 'photo1'), {
    retractedAt: new Date(),
    mediaThumb: deleteField(),
  })));

await check('withdrawing cannot leave the thumbnail behind', () =>
  assertFails(updateDoc(doc(alice, 'conversations', CONVERSATION, 'messages', 'photo2'), {
    retractedAt: new Date(),
  })));

await check('somebody else cannot withdraw your photo', () =>
  assertFails(updateDoc(doc(bob, 'conversations', CONVERSATION, 'messages', 'photo2'), {
    retractedAt: new Date(),
    mediaThumb: deleteField(),
  })));

console.log('\nCONVERSATIONS');

console.log('\nRETRACTION READ RACE');
const cancelled = doc(alice, 'conversations', CONVERSATION, 'messages', 'cancelled-race');
await assertSucceeds(setDoc(cancelled, enc()));
await check('sender can retain a hidden cancellation without a read receipt', () =>
  assertSucceeds(updateDoc(cancelled, { retractedAt: new Date(), retractedSeenBy: [], text: deleteField(), stickerId: deleteField(), mediaThumb: deleteField() })));
await check('an unread cancellation remains stored without the original plaintext', async () => {
  const value = (await assertSucceeds(getDoc(doc(bob, cancelled.path)))).data();
  if (!value.retractedAt || value.retractedSeenBy.length || 'text' in value || 'mediaThumb' in value) throw Error('Bad cancellation metadata');
});
await check('a delayed reader can acknowledge only their own viewing', () =>
  assertSucceeds(updateDoc(doc(bob, cancelled.path), { retractedSeenBy: [BOB] })));
await check('reader cannot erase a viewing acknowledgement', () =>
  assertFails(updateDoc(doc(bob, cancelled.path), { retractedSeenBy: [] })));
await check('sender cannot erase a delayed viewing acknowledgement', () =>
  assertFails(updateDoc(cancelled, { retractedAt: new Date(), retractedSeenBy: [] })));
await check('reader cannot claim a different participant saw the original', () =>
  assertFails(updateDoc(doc(bob, cancelled.path), { retractedSeenBy: [BOB, ALICE] })));
await check('reader cannot restore content while acknowledging a cancellation', () =>
  assertFails(updateDoc(doc(bob, cancelled.path), { text: 'synthetic', retractedSeenBy: [BOB] })));
await check('an outsider cannot acknowledge viewing', () =>
  assertFails(updateDoc(doc(mallory, cancelled.path), { retractedSeenBy: [BOB, MALLORY] })));
await check('viewing acknowledgement cannot be added before cancellation', async () => {
  const reference = doc(alice, 'conversations', CONVERSATION, 'messages', 'not-cancelled');
  await assertSucceeds(setDoc(reference, enc()));
  await assertFails(updateDoc(doc(bob, reference.path), { retractedSeenBy: [BOB] }));
});

await check('a member can query their own conversations', () =>
  assertSucceeds(getDocs(query(
    collection(alice, 'conversations'),
    where('memberIds', 'array-contains', ALICE),
  ))));

await check('cannot query conversations you are not in', () =>
  assertFails(getDocs(query(
    collection(mallory, 'conversations'),
    where('memberIds', 'array-contains', ALICE),
  ))));

await check('cannot create a conversation you are not a member of', () =>
  assertFails(addDoc(collection(mallory, 'conversations'), {
    type: 'direct',
    memberIds: [ALICE, BOB],
    acceptedBy: [MALLORY],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    lastMessageAt: serverTimestamp(),
  })));

await check('cannot start a conversation with the other side pre-accepted', () =>
  assertFails(addDoc(collection(alice, 'conversations'), {
    type: 'direct',
    memberIds: [ALICE, BOB],
    acceptedBy: [ALICE, BOB],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    lastMessageAt: serverTimestamp(),
  })));

await check('the invited side can accept for itself', () =>
  assertSucceeds(updateDoc(doc(bob, 'conversations', CONVERSATION), {
    acceptedBy: [ALICE, BOB],
  })));

await check('cannot accept on somebody else\'s behalf', () =>
  assertFails(updateDoc(doc(alice, 'conversations', CONVERSATION), {
    acceptedBy: [ALICE, BOB, MALLORY],
  })));

await check('a member cannot add somebody to the conversation', () =>
  assertFails(updateDoc(doc(alice, 'conversations', CONVERSATION), {
    memberIds: [ALICE, BOB, MALLORY],
  })));

await check('a member cannot remove the other member', () =>
  assertFails(updateDoc(doc(alice, 'conversations', CONVERSATION), {
    memberIds: [ALICE],
  })));

await check('a member cannot swap themselves for somebody else', () =>
  assertFails(updateDoc(doc(alice, 'conversations', CONVERSATION), {
    memberIds: [MALLORY, BOB],
  })));

await check('an outsider cannot add themselves', () =>
  assertFails(updateDoc(doc(mallory, 'conversations', CONVERSATION), {
    memberIds: [ALICE, BOB, MALLORY],
  })));

await check('a member can leave by removing only themselves', () =>
  assertSucceeds(updateDoc(doc(bob, 'conversations', LEAVING), {
    memberIds: [ALICE],
    updatedAt: serverTimestamp(),
  })));

await check('leaving cannot smuggle in a new member', () =>
  assertFails(updateDoc(doc(bob, 'conversations', LEAVING2), {
    memberIds: [ALICE, MALLORY],
  })));

await check('nobody can delete a conversation', () =>
  assertFails(deleteDoc(doc(alice, 'conversations', CONVERSATION))));

console.log('\nE2EE KEYS');

// 鍵は端末ごとに分けて置く。利用者ごとの1つの束に入れていたときは、2台目が
// 1台目の鍵を上書きし、取得側も端末を指定できなかった。
const otk = (db, user, device, key) =>
  doc(db, 'users', user, 'cryptoDevices', device, 'oneTimeKeys', key);

await check('can publish a one-time key for your own device', () =>
  assertSucceeds(setDoc(otk(alice, ALICE, 'device_a', 'AAAAAQ'), { json: '{"key":"x"}' })));

await check('two devices of one account keep separate keys', () =>
  assertSucceeds(setDoc(otk(alice, ALICE, 'device_b', 'AAAAAQ'), { json: '{"key":"y"}' })));

await check("cannot publish a key into somebody else's device", () =>
  assertFails(setDoc(otk(mallory, ALICE, 'device_a', 'AAAAAg'), { json: '{"key":"z"}' })));

await check('a peer can read a key to start a session', () =>
  assertSucceeds(getDoc(otk(bob, ALICE, 'device_a', 'AAAAAQ'))));

await check('a peer can take a key by deleting it', () =>
  assertSucceeds(deleteDoc(otk(bob, ALICE, 'device_a', 'AAAAAQ'))));

await check('a key cannot carry anything but the bundle', () =>
  assertFails(setDoc(otk(alice, ALICE, 'device_a', 'AAAAAw'), {
    json: '{"key":"x"}',
    stolen: 'extra',
  })));

await check('the old per-account key path is closed', () =>
  assertFails(setDoc(doc(alice, 'users', ALICE, 'oneTimeKeys', 'AAAAAQ'), {
    json: '{"key":"x"}',
  })));

console.log('\nAUDIT — 会話以外の節');

// --- 会話一覧に出る「最後の1行」。中身の検査が無い。
await check('can write your own last-message preview', () =>
  assertSucceeds(updateDoc(doc(bob, 'conversations', CONVERSATION), {
    lastMessage: { preview: '🔒 メッセージ', senderId: BOB, kind: 'enc', sentAt: serverTimestamp() },
    lastMessageAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })));

await check('cannot smuggle extra fields into the last-message preview', () =>
  assertFails(updateDoc(doc(bob, 'conversations', CONVERSATION), {
    lastMessage: { preview: 'x', senderId: BOB, kind: 'enc', sentAt: serverTimestamp(), extra: 'y' },
  })));

await check('a last-message preview has a length ceiling', () =>
  assertFails(updateDoc(doc(bob, 'conversations', CONVERSATION), {
    lastMessage: { preview: 'x'.repeat(201), senderId: BOB, kind: 'enc', sentAt: serverTimestamp() },
  })));

await check('can still write your own profile photo', () =>
  assertSucceeds(setDoc(doc(alice, 'users', ALICE, 'public', 'photo'), {
    bytes: Bytes.fromUint8Array(new Uint8Array(32)),
    updatedAt: serverTimestamp(),
  })));

await check('cannot forge the last-message preview', () =>
  assertFails(updateDoc(doc(bob, 'conversations', CONVERSATION), {
    lastMessage: { preview: '今日は休みます', senderId: ALICE, kind: 'text' },
    lastMessageAt: serverTimestamp(),
  })));

// --- 招待コード。プロフィールの欄と、コードの台帳が別々に存在する。
await check("can put somebody else's invite code in your own profile（既知・下記）", () =>
  assertSucceeds(setDoc(doc(mallory, 'users', MALLORY), {
    displayName: 'Mallory',
    inviteCode: 'BBBB2222',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })));

await check('cannot take over an invite code that is already taken', () =>
  assertFails(setDoc(doc(mallory, 'inviteCodes', 'BBBB2222'), { uid: MALLORY })));

// --- 公開プロフィール。写真の大きさは見ているが、項目は見ていない。
await check('cannot stuff arbitrary fields into your public profile', () =>
  assertFails(setDoc(doc(alice, 'users', ALICE, 'public', 'card'), {
    bytes: Bytes.fromUint8Array(new Uint8Array(16)),
    smuggled: 'x'.repeat(100000),
  })));

// --- 写真の本体。ID は内容の SHA-256 のはずだが、規則は照合していない。
await check('cannot store bytes under an id that is not their hash', () =>
  assertFails(setDoc(doc(mallory, 'media', 'f'.repeat(64)), {
    bytes: Bytes.fromUint8Array(new Uint8Array([1, 2, 3])),
    byteCount: 3,
  })));

// --- スタンプ。所有者以外が消せてはいけない。
await check("cannot delete somebody else's sticker", async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'stickers', 'stk1'), {
      ownerId: ALICE,
      bytes: Bytes.fromUint8Array(new Uint8Array(8)),
      contentHash: 'h',
      widthPx: 64,
      heightPx: 64,
    });
  });
  await assertFails(deleteDoc(doc(mallory, 'stickers', 'stk1')));
});

// --- 投票。1人1件を、匿名ハッシュで管理し、他人の名前や生の uid では入れられないこと。
await check('cannot vote as somebody else or with raw uid', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'feedback', 'fb1'), {
      authorHash: feedbackAuthorHash('fb1', ALICE),
      title: 't',
      body: 'b',
      category: 'bug',
    });
  });
  await assertFails(setDoc(doc(mallory, 'feedback', 'fb1', 'votes', ALICE), { createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(mallory, 'feedback', 'fb1', 'votes', MALLORY), { createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(mallory, 'feedback', 'fb1', 'votes', feedbackVoteHash('fb1', ALICE)), { createdAt: serverTimestamp() }));
});

// --- to-device の受信箱。差出人は自分の投函だけ読み返せる約束になっている。
await check("cannot read somebody else's mailbox entry", async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users', ALICE, 'toDevice', 'ev9'), {
      senderId: BOB,
      body: 'ciphertext', eventType: 'm.room.encrypted', createdAt: serverTimestamp(),
    });
  });
  await assertFails(getDoc(doc(mallory, 'users', ALICE, 'toDevice', 'ev9')));
});

console.log('\nDISCOVERY');

await check('cannot list the users collection', () =>
  assertFails(getDocs(collection(alice, 'users'))));

await check('cannot list invite codes', () =>
  assertFails(getDocs(collection(alice, 'inviteCodes'))));

await check('can resolve a known invite code', () =>
  assertSucceeds(getDoc(doc(alice, 'inviteCodes', 'BBBB2222'))));

await check("cannot edit somebody else's profile", () =>
  assertFails(updateDoc(doc(mallory, 'users', ALICE), { displayName: 'hacked' })));

await check("cannot read somebody else's settings", () =>
  assertFails(getDoc(doc(mallory, 'users', ALICE, 'settings', 'app'))));

console.log('\nREAD STATE');

await check('cannot mark a message read on behalf of another member', () =>
  assertFails(setDoc(doc(bob, 'conversations', CONVERSATION, 'reads', ALICE), {
    lastReadAt: new Date(),
  })));

await check('can mark your own read position', () =>
  assertSucceeds(setDoc(doc(bob, 'conversations', CONVERSATION, 'reads', BOB), {
    lastReadAt: new Date(),
  })));

console.log('\nFEEDBACK');

await check('can submit anonymous feedback with per-post authorHash and withdraw it', async () => {
  const ref = doc(alice, 'feedback', 'fb_anon_1');
  await assertSucceeds(setDoc(ref, {
    authorHash: feedbackAuthorHash('fb_anon_1', ALICE),
    title: 'スワイプが気持ちいい',
    body: '',
    category: 'ui',
    createdAt: serverTimestamp(),
  }));
  await assertFails(deleteDoc(doc(bob, 'feedback', 'fb_anon_1')));
  await assertSucceeds(deleteDoc(ref));
});

await check('cannot submit feedback with raw authorId or another user hash', async () => {
  await assertFails(setDoc(doc(alice, 'feedback', 'fb_raw'), {
    authorId: ALICE,
    title: 'raw uid',
    body: '',
    category: 'ui',
    createdAt: serverTimestamp(),
  }));
  await assertFails(setDoc(doc(alice, 'feedback', 'fb_forged'), {
    authorHash: feedbackAuthorHash('fb_forged', BOB),
    title: 'forged',
    body: '',
    category: 'ui',
    createdAt: serverTimestamp(),
  }));
});

await check('legacy feedback with authorId can still be withdrawn only by its author', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'feedback', 'fb_legacy'), {
      authorId: ALICE,
      title: 'old',
      body: '',
      category: 'other',
    });
  });
  await assertFails(deleteDoc(doc(bob, 'feedback', 'fb_legacy')));
  await assertSucceeds(deleteDoc(doc(alice, 'feedback', 'fb_legacy')));
});

console.log('\nCALL LIFECYCLE');
const callRef = db => doc(db, 'conversations', CONVERSATION, 'calls', 'synthetic_call');
await check('caller can create a ringing call', () => assertSucceeds(setDoc(callRef(alice), {
  callerId: ALICE, kind: 'audio', state: 'ringing', startedAt: serverTimestamp(),
})));
await check('callee can answer', () => assertSucceeds(updateDoc(callRef(bob), { state: 'connecting', answeredBy: BOB })));
await check('a peer cannot claim another account answered', () => assertFails(updateDoc(callRef(alice), { answeredBy: MALLORY })));
await check('call can connect', () => assertSucceeds(updateDoc(callRef(alice), { state: 'active' })));
await check('late setup cannot regress a connected call', () => assertFails(updateDoc(callRef(bob), { state: 'connecting' })));
await check('caller can end the call during setup or conversation', () => assertSucceeds(updateDoc(callRef(alice), { state: 'ended', endedAt: new Date(), endReason: 'hangup' })));
await check('late answer cannot resurrect an ended call', () => assertFails(updateDoc(callRef(bob), { state: 'connecting', answeredBy: BOB })));
await check('late connection callback cannot resurrect an ended call', () => assertFails(updateDoc(callRef(alice), { state: 'active' })));
await check('next video call is independent of ended voice call', () => assertSucceeds(setDoc(doc(bob, 'conversations', CONVERSATION, 'calls', 'synthetic_video'), {
  callerId: BOB, kind: 'video', state: 'ringing', startedAt: serverTimestamp(),
})));

const timedRef = db => doc(db, 'conversations', CONVERSATION, 'calls', 'synthetic_timed');
await check('the answer can carry the server time', async () => {
  await assertSucceeds(setDoc(timedRef(alice), { callerId: ALICE, kind: 'audio', state: 'ringing', startedAt: serverTimestamp() }));
  await assertFails(updateDoc(timedRef(bob), { state: 'connecting', answeredBy: BOB, answeredAt: new Date(0) }));
  await assertFails(updateDoc(timedRef(bob), { answeredAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(timedRef(bob), { state: 'connecting', answeredBy: BOB, answeredAt: serverTimestamp() }));
});
await check('the answer time cannot be rewritten later', () => assertFails(updateDoc(timedRef(alice), { state: 'active', answeredAt: serverTimestamp() })));
await check('a timed call can still end', () => assertSucceeds(updateDoc(timedRef(alice), { state: 'ended', endedAt: serverTimestamp(), endReason: 'hangup' })));

await check('a member cannot remove another member acceptance', () => assertFails(updateDoc(doc(alice, 'conversations', CONVERSATION), { acceptedBy: [ALICE] })));
await check('direct conversations cannot have three members', () => assertFails(setDoc(doc(alice, 'conversations', 'synthetic-three'), { type: 'direct', memberIds: [ALICE, BOB, MALLORY], acceptedBy: [ALICE], lastMessage: null })));
await check('new conversation cannot contain a forged preview', () => assertFails(setDoc(doc(alice, 'conversations', 'synthetic-preview'), { type: 'direct', memberIds: [ALICE, BOB], acceptedBy: [ALICE], lastMessage: { senderId: BOB, preview: 'Synthetic forgery' } })));
await check('conversation members cannot contain duplicates', () => assertFails(setDoc(doc(alice, 'conversations', 'synthetic-duplicates'), { type: 'group', memberIds: [ALICE, BOB, BOB], acceptedBy: [ALICE] })));

// ---------------------------------------------------------------------------------
// 監査で見つかった穴の再現。どれも、直す前は通っていた。

console.log('\nAUDIT 2026-10-11');

await check('an unaccepted invitation cannot ring the invited account', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'conversations', 'conv_pending'), {
      type: 'direct', title: null, memberIds: [MALLORY, BOB], acceptedBy: [MALLORY],
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(), lastMessageAt: serverTimestamp(), lastMessage: null,
    });
  });
  await assertFails(setDoc(doc(mallory, 'conversations', 'conv_pending', 'calls', 'c1'), {
    callerId: MALLORY, kind: 'audio', state: 'ringing', startedAt: serverTimestamp(),
  }));
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await updateDoc(doc(ctx.firestore(), 'conversations', 'conv_pending'), { acceptedBy: [MALLORY, BOB] });
  });
  await assertSucceeds(setDoc(doc(mallory, 'conversations', 'conv_pending', 'calls', 'c1'), {
    callerId: MALLORY, kind: 'audio', state: 'ringing', startedAt: serverTimestamp(),
  }));
});

await check('a conversation from before acceptance existed counts as accepted by everyone', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'conversations', 'conv_old'), {
      type: 'direct', title: null, memberIds: [ALICE, BOB],
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(), lastMessageAt: serverTimestamp(), lastMessage: null,
    });
  });
  await assertSucceeds(setDoc(doc(alice, 'conversations', 'conv_old', 'calls', 'c1'), {
    callerId: ALICE, kind: 'audio', state: 'ringing', startedAt: serverTimestamp(),
  }));
});

await check('an encrypted message cannot carry plaintext fields', async () => {
  const messages = collection(alice, 'conversations', CONVERSATION, 'messages');
  await assertFails(addDoc(messages, enc({ text: 'S'.repeat(500000) })));
  await assertFails(addDoc(messages, enc({ text: 'plain' })));
  await assertFails(addDoc(messages, enc({ stickerId: 'abc' })));
  await assertFails(addDoc(messages, enc({ mediaThumb: Bytes.fromUint8Array(new Uint8Array(10)) })));
  await assertSucceeds(addDoc(messages, enc({ replyToId: 'm1', replyToName: 'Bob', replyToExcerpt: '🔒 メッセージ' })));
});

await check('new plaintext text and stickers are refused', async () => {
  const messages = collection(alice, 'conversations', CONVERSATION, 'messages');
  await assertFails(addDoc(messages, { senderId: ALICE, kind: 'text', text: 'hi', sentAt: serverTimestamp(), reactions: {} }));
  await assertFails(addDoc(messages, { senderId: ALICE, kind: 'sticker', stickerId: 'st_ok', sentAt: serverTimestamp(), reactions: {} }));
});

await check('the readable reply excerpt can only be the placeholder', async () => {
  const messages = collection(alice, 'conversations', CONVERSATION, 'messages');
  // Android と Web が実際に送る形。
  await assertSucceeds(addDoc(messages, enc({ replyToId: 'm1', replyToName: '', replyToExcerpt: '🔒 メッセージ' })));
  await assertSucceeds(addDoc(messages, enc({ replyToId: 'm1' })));
  await assertFails(addDoc(messages, enc({ replyToId: 'm1', replyToName: 'Bob', replyToExcerpt: '明日3時に駅で' })));
  await assertFails(addDoc(messages, enc({ replyToId: 'm1', replyToName: 'Bob', replyToExcerpt: '🔒 メッセージ 明日3時に駅で' })));
  await assertFails(addDoc(messages, enc({ replyToExcerpt: 42 })));
});

await check('a read position cannot be set far in the future', async () => {
  const receipt = doc(bob, 'conversations', CONVERSATION, 'reads', BOB);
  await assertFails(setDoc(receipt, { lastReadAt: Timestamp.fromMillis(Date.now() + 2 * 3600 * 1000) }));
  await assertFails(setDoc(receipt, { lastReadAt: Timestamp.fromMillis(Date.now() + 365 * 86400 * 1000) }));
  await assertSucceeds(setDoc(receipt, { lastReadAt: Timestamp.fromMillis(Date.now() + 10 * 60 * 1000) }));
});

await check('string fields of other message kinds have ceilings too', async () => {
  const messages = collection(alice, 'conversations', CONVERSATION, 'messages');
  await assertFails(addDoc(messages, { senderId: ALICE, kind: 'sticker', stickerId: 'a'.repeat(500000), sentAt: serverTimestamp(), reactions: {} }));
  await assertFails(addDoc(messages, { senderId: ALICE, kind: 'sticker', stickerId: 'ok', text: 'S'.repeat(500000), sentAt: serverTimestamp(), reactions: {} }));
});

await check('a vote needs an existing post, uses anonymous voteHash, and carries nothing else', async () => {
  const noParentKey = feedbackVoteHash('no-parent', BOB);
  await assertFails(setDoc(doc(bob, 'feedback', 'no-parent', 'votes', noParentKey), { createdAt: serverTimestamp() }));
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'feedback', 'fb2'), {
      authorHash: feedbackAuthorHash('fb2', ALICE),
      title: 't',
      body: 'b',
      category: 'bug',
    });
    await setDoc(doc(ctx.firestore(), 'feedback', 'fb2', 'votes', ALICE), { createdAt: serverTimestamp() });
  });
  const voteKey = feedbackVoteHash('fb2', BOB);
  await assertFails(setDoc(doc(bob, 'feedback', 'fb2', 'votes', BOB), { createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(bob, 'feedback', 'fb2', 'votes', voteKey), { createdAt: serverTimestamp(), unvalidated: Bytes.fromUint8Array(new Uint8Array(500000)) }));
  await assertSucceeds(setDoc(doc(bob, 'feedback', 'fb2', 'votes', voteKey), { createdAt: serverTimestamp() }));
  await assertFails(deleteDoc(doc(alice, 'feedback', 'fb2', 'votes', voteKey)));
  await assertSucceeds(deleteDoc(doc(bob, 'feedback', 'fb2', 'votes', voteKey)));
  // 移行前の生の uid 票も本人だけ取り消せる。
  await assertFails(deleteDoc(doc(bob, 'feedback', 'fb2', 'votes', ALICE)));
  await assertSucceeds(deleteDoc(doc(alice, 'feedback', 'fb2', 'votes', ALICE)));
});

console.log('\nAUDIT 2026-12-13');

await check('pinned ed25519 in trustedDevices rejects substituted signing key', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users', ALICE, 'trustedDevices', 'DEV_PIN'), {
      curve25519: 'abc+def/ghi',
      curvePattern: 'abc\\+def\\\\?/ghi',
      ed25519: 'ed+key/123',
      ed25519Pattern: 'ed\\+key\\\\?/123',
      verifiedAt: Timestamp.fromMillis(5),
      revoked: false,
    });
  });
  await assertSucceeds(setDoc(doc(alice, 'users', ALICE, 'cryptoDevices', 'DEV_PIN'), {
    deviceId: 'DEV_PIN',
    json: deviceJson('abc+def/ghi', { device: 'DEV_PIN', ed: 'ed+key/123' }),
    updatedAt: serverTimestamp(),
  }));
  await assertSucceeds(setDoc(doc(alice, 'users', ALICE, 'cryptoDevices', 'DEV_PIN'), {
    deviceId: 'DEV_PIN',
    json: deviceJson('abc+def/ghi', { device: 'DEV_PIN', ed: 'ed+key/123', escapeSlash: true }),
    updatedAt: serverTimestamp(),
  }));
  await assertFails(setDoc(doc(alice, 'users', ALICE, 'cryptoDevices', 'DEV_PIN'), {
    deviceId: 'DEV_PIN',
    json: deviceJson('abc+def/ghi', { device: 'DEV_PIN', ed: 'attackerEdKey' }),
    updatedAt: serverTimestamp(),
  }));
});

await check('a trusted record without a pinned signing key cannot publish', async () => {
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'users', ALICE, 'trustedDevices', 'DEV_OLD'), {
      curve25519: 'abc+def/ghi', curvePattern: 'abc\\+def\\\\?/ghi', verifiedAt: Timestamp.fromMillis(5), revoked: false,
    }));
  await assertFails(setDoc(doc(alice, 'users', ALICE, 'cryptoDevices', 'DEV_OLD'), {
    deviceId: 'DEV_OLD', json: deviceJson('abc+def/ghi', { device: 'DEV_OLD' }), updatedAt: serverTimestamp(),
  }));
});

await check('public profile rejects non-photo docId, list, and non-timestamp updatedAt', async () => {
  await assertFails(setDoc(doc(alice, 'users', ALICE, 'public', 'other'), {
    bytes: Bytes.fromUint8Array(new Uint8Array(16)),
    updatedAt: serverTimestamp(),
  }));
  await assertFails(setDoc(doc(alice, 'users', ALICE, 'public', 'photo'), {
    bytes: Bytes.fromUint8Array(new Uint8Array(16)),
    updatedAt: 'X'.repeat(500000),
  }));
  await assertFails(getDocs(collection(bob, 'users', ALICE, 'public')));
});

await check('cryptoDevices rejects non-timestamp updatedAt', () =>
  assertFails(setDoc(doc(alice, 'users', ALICE, 'cryptoDevices', 'DEV1'), {
    deviceId: 'DEV1',
    json: DEV1_JSON,
    updatedAt: 'X'.repeat(500000),
  })));

await check('conversations update rejects forged timestamps or smuggled values', async () => {
  await assertFails(updateDoc(doc(bob, 'conversations', CONVERSATION), {
    lastMessageAt: Timestamp.fromMillis(Date.UTC(9999, 0, 1)),
  }));
  await assertFails(updateDoc(doc(bob, 'conversations', CONVERSATION), {
    updatedAt: 'X'.repeat(500000),
  }));
  await assertFails(updateDoc(doc(bob, 'conversations', CONVERSATION), {
    lastMessage: {
      preview: '🔒 メッセージ',
      senderId: BOB,
      kind: 'enc',
      sentAt: Timestamp.fromMillis(Date.UTC(9999, 0, 1)),
    },
  }));
});

await check('non-enc messages cannot smuggle ciphertext or cross-kind fields', async () => {
  const messages = collection(alice, 'conversations', CONVERSATION, 'messages');
  await assertFails(addDoc(messages, {
    senderId: ALICE, kind: 'text', text: 'hi', ciphertext: 'S'.repeat(500000),
    sentAt: serverTimestamp(), reactions: {},
  }));
  await assertFails(addDoc(messages, {
    senderId: ALICE, kind: 'text', text: 'hi', callKind: 'S'.repeat(500000),
    sentAt: serverTimestamp(), reactions: {},
  }));
  await assertFails(addDoc(messages, {
    senderId: ALICE, kind: 'sticker', stickerId: 'st_ok', mediaW: 'S'.repeat(500000),
    sentAt: serverTimestamp(), reactions: {},
  }));
});

await check('client cannot delete cryptoDevices or list/delete push devices or list trustedDevices', async () => {
  await assertFails(deleteDoc(doc(alice, 'users', ALICE, 'cryptoDevices', 'DEV_PIN')));
  await assertSucceeds(getDoc(doc(alice, 'users', ALICE, 'trustedDevices', 'DEV_PIN')));
  await assertFails(getDocs(collection(alice, 'users', ALICE, 'trustedDevices')));
  const pushRef = doc(alice, 'users', ALICE, 'devices', 'push_dev_1');
  await assertSucceeds(setDoc(pushRef, {
    fcmToken: 'tok-synthetic-1',
    platform: 'android',
    osApiLevel: 35,
    updatedAt: serverTimestamp(),
  }));
  await assertSucceeds(getDoc(pushRef));
  await assertFails(getDocs(collection(alice, 'users', ALICE, 'devices')));
  await assertFails(deleteDoc(pushRef));
  await assertFails(getDoc(doc(bob, 'users', ALICE, 'devices', 'push_dev_1')));
});


console.log('\nSUSPENSION');
const conversationRef = db => doc(db, 'conversations', CONVERSATION);
const setSuspended = (owner, on) => testEnv.withSecurityRulesDisabled(async (ctx) => {
  const ref = doc(ctx.firestore(), 'suspended', owner);
  if (on) await setDoc(ref, { at: new Date() });
  else await deleteDoc(ref);
});
await check('before suspension a member reads their conversation', () => assertSucceeds(getDoc(conversationRef(bob))));
await setSuspended(BOB, true);
await check('a suspended member cannot read their conversation', () => assertFails(getDoc(conversationRef(bob))));
await check('a suspended member cannot send', () => assertFails(setDoc(doc(bob, 'conversations', CONVERSATION, 'messages', 'while_suspended'), {
  senderId: BOB, kind: 'enc', ciphertext: 'synthetic', sentAt: serverTimestamp(), reactions: {},
})));
await check('a suspended member cannot place a call', () => assertFails(setDoc(doc(bob, 'conversations', CONVERSATION, 'calls', 'while_suspended'), {
  callerId: BOB, kind: 'audio', state: 'ringing', startedAt: serverTimestamp(),
})));
await check('a suspended account cannot write its profile', () => assertFails(setDoc(doc(bob, 'users', BOB), { displayName: 'synthetic' })));
await check('a suspended account can read that it is suspended', () => assertSucceeds(getDoc(doc(bob, 'suspended', BOB))));
await check('nobody else can read that it is suspended', () => assertFails(getDoc(doc(alice, 'suspended', BOB))));
await check('a suspended account cannot lift its own suspension', () => assertFails(deleteDoc(doc(bob, 'suspended', BOB))));
await check('an account cannot suspend somebody else', () => assertFails(setDoc(doc(bob, 'suspended', ALICE), { at: new Date() })));
await check('the other member keeps reading', () => assertSucceeds(getDoc(conversationRef(alice))));
await setSuspended(BOB, false);
await check('lifting the suspension restores access', () => assertSucceeds(getDoc(conversationRef(bob))));

await testEnv.cleanup();

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
