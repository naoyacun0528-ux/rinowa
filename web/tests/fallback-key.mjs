// ワンタイム鍵は、ログインした人なら他人の分も消せる。全部消されても、新しい相手からのメッセージが読めることを確かめる。
import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = 'http://127.0.0.1:5173/app/';
const store = 'http://127.0.0.1:8080/v1/projects/echo-cfe37/databases/(default)/documents';
const admin = { Authorization: 'Bearer owner' };
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const password = 'LocalTest123!';

async function device(label) {
  const context = await browser.newContext(), page = await context.newPage();
  await page.goto(base + 'icon.svg');
  await page.evaluate(async ({ address, password }) => {
    const source = await (await fetch('/app/src/firebase.ts')).text();
    const f = await import('/app/src/firebase.ts');
    const a = await import(source.match(/from\s+"([^"]*firebase_auth[^"]*)"/)[1]);
    window.fs = await import(source.match(/from\s+"([^"]*firebase_firestore[^"]*)"/)[1]);
    await a.createUserWithEmailAndPassword(f.auth, address, password);
    const lookup = await (await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:update?key=emulator', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ localId: f.auth.currentUser.uid, emailVerified: true }),
    })).json();
    if (lookup.error) throw Error(JSON.stringify(lookup.error));
    await f.auth.currentUser.reload(); await f.auth.currentUser.getIdToken(true);
    window.owner = f.auth.currentUser.uid; window.db = f.db;
    const { WebCrypto } = await import('/app/src/crypto.ts');
    window.engine = await WebCrypto.open(window.owner);
    await window.engine.ensureTrusted();
    // アプリの起動と同じ順：公開 → 受信（在庫の確認）→ 足りない鍵の公開。
    await window.engine.pump();
    await window.engine.receive();
    await window.engine.pump();
  }, { address: `fallback-${label}-${Date.now()}@example.test`, password });
  return { page, ...(await page.evaluate(() => ({ uid: window.owner, device: window.engine.device }))) };
}
const keysOf = async ({ uid, device }) =>
  (await (await fetch(`${store}/users/${uid}/cryptoDevices/${device}/oneTimeKeys?pageSize=300`, { headers: admin })).json()).documents || [];
async function deliver(from, to, room, text) {
  const cipher = await from.page.evaluate(
    ({ room, members, text }) => window.engine.encrypt(room, members, text),
    { room, members: [from.uid, to.uid], text },
  );
  let opened = null;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && opened !== text) {
    opened = await to.page.evaluate(async ({ room, sender, cipher }) => {
      await window.engine.receive();
      return window.engine.decrypt(room, sender, cipher);
    }, { room, sender: from.uid, cipher });
    if (opened !== text) await to.page.waitForTimeout(300);
  }
  return opened;
}

const timer = setTimeout(() => { console.error('fallback test timeout'); void browser.close(); }, 180000);
try {
  const victim = await device('victim');
  const published = await keysOf(victim);
  assert.ok(published.length > 0, 'the device publishes one-time keys');
  // 端末一覧を見に行くだけで、鍵が作り足されないこと。
  for (let round = 0; round < 3; round++)
    await victim.page.evaluate(async () => {
      window.engine.prepared.clear();
      await window.engine.prepareRoom('idle-room', [window.owner]);
    });
  assert.equal((await keysOf(victim)).length, published.length, 'refreshing device lists does not mint one-time keys');
  console.log('PASS: refreshing device lists does not mint one-time keys.');
  const sender = await device('sender');
  const attacker = await device('attacker');

  // 嫌がらせと同じことを、他人のログインで行う。
  const removed = await attacker.page.evaluate(async ({ uid, device }) => {
    const rows = await window.fs.getDocs(window.fs.collection(window.db, 'users', uid, 'cryptoDevices', device, 'oneTimeKeys'));
    for (const row of rows.docs) await window.fs.deleteDoc(row.ref);
    return rows.size;
  }, { uid: victim.uid, device: victim.device });
  assert.equal(removed, published.length);
  assert.equal((await keysOf(victim)).length, 0, 'every one-time key is gone');

  assert.equal(await deliver(sender, victim, 'fallback-room-1', 'after-drain'), 'after-drain',
    'a new sender is readable even with no one-time keys left');
  console.log('PASS: a new sender is readable after every one-time key was deleted.');

  // fallback key は1回で減らない。受信した側が補充した分をもう一度消して、別の相手でも同じことを確かめる。
  for (const row of await keysOf(victim))
    await fetch(`http://127.0.0.1:8080/v1/${row.name}`, { method: 'DELETE', headers: admin });
  const second = await device('second');
  assert.equal(await deliver(second, victim, 'fallback-room-2', 'after-drain-again'), 'after-drain-again');
  console.log('PASS: the fallback key serves a second sender too.');

  const tamper = await attacker.page.evaluate(async ({ uid, device }) => {
    const ref = window.fs.doc(window.db, 'users', uid, 'cryptoDevices', device);
    const attempt = async (value) => {
      try { await window.fs.updateDoc(ref, { fallback: value }); return 'allowed'; }
      catch (error) { return error.code; }
    };
    return [await attempt('{}'), await attempt(window.fs.deleteField())];
  }, { uid: victim.uid, device: victim.device });
  assert.deepEqual(tamper, ['permission-denied', 'permission-denied'], 'nobody else can replace or remove the fallback key');
  console.log('PASS: another user cannot replace or remove the fallback key.');
} finally { clearTimeout(timer); await browser.close(); }
