// パスワードだけを知っている人が、メールの確認を通さない端末から、何もできないこと。
// 1つ目の壁は Rules（端末の印の無い証明を断る）、2つ目は受け取る側（公開されていない鍵の封筒を開かない）。
import { browserExecutable } from './browser.mjs';
import { admin, base, engineDevice, put, seedRoom, store, str } from './accounts.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const timer = setTimeout(() => { console.error('impostor timeout'); void browser.close(); }, 90000);
try {
  const [victim, peer] = await Promise.all([engineDevice(browser, 'impostor-victim'), engineDevice(browser, 'impostor-peer')]);
  const page = await (await browser.newContext()).newPage();
  await page.goto(base + 'icon.svg');
  const device = await page.evaluate(async email => {
    const source = await (await fetch('/app/src/firebase.ts')).text();
    const f = await import('/app/src/firebase.ts');
    const a = await import(source.match(/from\s+"([^"]*firebase_auth[^"]*)"/)[1]);
    window.fs = await import(source.match(/from\s+"([^"]*firebase_firestore[^"]*)"/)[1]);
    await a.signInWithEmailAndPassword(f.auth, email, 'LocalTest123!');
    window.owner = f.auth.currentUser.uid; window.db = f.db;
    const { WebCrypto } = await import('/app/src/crypto.ts');
    window.engine = await WebCrypto.open(window.owner);
    await window.engine.ensureTrusted();
    if (window.engine.trustState === 'trusted') throw Error('確認なしで通ってしまった');
    window.auth = a;
    // 自分の鍵の公開は Rules に断られる。断られたことを無視して進む、改造した端末を真似る。
    window.engine.upload = async () => JSON.stringify({ one_time_key_counts: { signed_curve25519: 50 } });
    return window.engine.device;
  }, victim.email);

  // 本人が確認済みの端末で書いたものを、触ってみる。
  const target = `impostor-target-${Date.now()}`;
  await seedRoom(target, { members: [victim.uid, peer.uid] });
  await put(`users/${victim.uid}`, { displayName: str('本人') });
  const sent = await victim.page.evaluate(async ({ target, members }) => {
    const { fs, db, engine, owner } = window;
    return (await fs.addDoc(fs.collection(db, 'conversations', target, 'messages'), {
      senderId: owner, kind: 'enc', ciphertext: await engine.encrypt(target, members, 'x'), sentAt: fs.serverTimestamp(), reactions: {},
    })).id;
  }, { target, members: [victim.uid, peer.uid] });
  const outcomes = await page.evaluate(async ({ target, sent, peer }) => {
    const { fs, db, owner } = window, room = fs.doc(db, 'conversations', target), message = fs.doc(room, 'messages', sent);
    const attempts = {
      会話の一覧を読む: () => fs.getDocsFromServer(fs.query(fs.collection(db, 'conversations'), fs.where('memberIds', 'array-contains', owner))),
      会話から抜ける: () => fs.updateDoc(room, { memberIds: fs.arrayRemove(owner), updatedAt: fs.serverTimestamp() }),
      取り消す: () => fs.updateDoc(message, { retractedAt: fs.serverTimestamp(), retractedSeenBy: [], ciphertext: fs.deleteField() }),
      消す: () => fs.deleteDoc(message),
      受信箱を見る: () => fs.getDocsFromServer(fs.collection(db, 'users', owner, 'toDevice')),
      封筒を置く: () => fs.addDoc(fs.collection(db, 'users', peer, 'toDevice'), { senderId: owner, eventType: 'm.room.encrypted', body: '{}', createdAt: fs.serverTimestamp() }),
      プロフィールを消す: () => fs.deleteDoc(fs.doc(db, 'users', owner)),
    };
    const result = {};
    for (const [name, attempt] of Object.entries(attempts)) result[name] = await attempt().then(() => '通った', error => error.code);
    return result;
  }, { target, sent, peer: peer.uid });
  for (const [name, outcome] of Object.entries(outcomes)) assert.equal(outcome, 'permission-denied', name);
  assert.equal(await page.evaluate(() => window.engine.deleteAccount('x.e30.x').then(() => '通った', error => error.status)), 403, '退会もできない');
  console.log('PASS a password alone cannot read, leave, retract, delete or close the account.');

  // ここから先は、1つ目の壁が破られたとしても、の試験。印だけを与える（公開鍵は合わないので、公開はできないまま）。
  await put(`users/${victim.uid}/trustedDevices/${device}`, { curve25519: str('other'), curvePattern: str('other'), ed25519Pattern: str('other'), revoked: { booleanValue: false } });
  await page.evaluate(async device => {
    const { auth } = await import('/app/src/firebase.ts');
    await window.auth.signInWithCustomToken(auth, JSON.stringify({ uid: window.owner, claims: { device } }));
  }, device);

  const room = `impostor-${Date.now()}`, members = [victim.uid, peer.uid];
  const seal = (from, text) => from.evaluate(({ room, members, text }) => window.engine.encrypt(room, members, text), { room, members, text });
  const read = sealed => peer.page.evaluate(({ room, sender, sealed }) => window.engine.decryptStatus(room, sender, sealed), { room, sender: victim.uid, sealed });

  const forged = await seal(page, 'にせもの');
  assert.equal((await fetch(`${store}/users/${victim.uid}/cryptoDevices/${device}`, { headers: admin })).status, 404, '確認していない端末の鍵は公開されていない');
  await peer.page.evaluate(() => window.engine.receive());
  assert.equal((await read(forged)).plaintext, null, '確認していない端末が作ったものは、本人の名前で開かない');

  // 本物は、相手がまだ一度も鍵を調べていなくても読める。
  const real = await seal(victim.page, '本物');
  await peer.page.evaluate(() => window.engine.receive());
  assert.equal((await read(real)).plaintext, '本物');
  assert.equal((await read(forged)).plaintext, null, '何度受け取り直しても開かない');
  console.log('PASS a device that skipped the mail check cannot speak in its owner\'s name.');

  // 履歴の受け渡しを装って、にせの鍵を本人の端末に入れることもできない。
  await victim.page.evaluate(() => window.engine.requestHistorySync());
  const count = () => victim.page.evaluate(() => window.engine.roomKeyCount());
  const before = await count();
  await page.evaluate(async target => {
    const { engine, fs, db, owner } = window;
    await engine.prepareRoom('impostor-warmup', [owner]);
    const request = (await fs.getDocs(fs.collection(db, 'users', owner, 'settings'))).docs.map(row => row.data()).find(row => row.device === target);
    engine.historySent.clear();
    if (!request) throw Error('依頼が見えない');
    await engine.synchronizeHistory();
  }, victim.device);
  await victim.page.evaluate(() => window.engine.receive());
  assert.equal(await count(), before, '確認していない端末からは、過去の鍵を受け取らない');
  console.log('PASS a device that skipped the mail check cannot plant history keys.');
} finally { clearTimeout(timer); await browser.close(); }
