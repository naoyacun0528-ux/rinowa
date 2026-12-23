// パスワードだけを知っている人が、メールの確認を通さない端末から、本人の名前でメッセージを読ませられないこと。
// Rules は「書いたのが本人のアカウントか」までしか見られない。どの端末かは、受け取る側が確かめる。
import { browserExecutable } from './browser.mjs';
import { admin, base, engineDevice, store } from './accounts.mjs';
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
    // 自分の鍵の公開は Rules に断られる。断られたことを無視して進む、改造した端末を真似る。
    window.engine.upload = async () => JSON.stringify({ one_time_key_counts: { signed_curve25519: 50 } });
    return window.engine.device;
  }, victim.email);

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
