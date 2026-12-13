import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = 'http://127.0.0.1:5173/rinowa/app/';
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const email = `key-sync-${Date.now()}@example.test`, password = 'LocalTest123!';
async function device(register, address = email) {
  const context = await browser.newContext(), page = await context.newPage();
  await page.goto(base + 'icon.svg');
  await page.evaluate(async ({register,address,password}) => {
    const source = await (await fetch('/rinowa/app/src/firebase.ts')).text();
    const f = await import('/rinowa/app/src/firebase.ts');
    const a = await import(source.match(/from\s+"([^"]*firebase_auth[^"]*)"/)[1]);
    window.fs = await import(source.match(/from\s+"([^"]*firebase_firestore[^"]*)"/)[1]);
    await (register ? a.createUserWithEmailAndPassword : a.signInWithEmailAndPassword)(f.auth,address,password);
    if (register) {
      const lookup = await (await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:update?key=emulator', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
        body: JSON.stringify({ localId: f.auth.currentUser.uid, emailVerified: true }),
      })).json();
      if (lookup.error) throw Error(JSON.stringify(lookup.error));
    }
    await f.auth.currentUser.reload(); await f.auth.currentUser.getIdToken(true);
    window.owner = f.auth.currentUser.uid; window.db = f.db;
    const {WebCrypto} = await import('/rinowa/app/src/crypto.ts');
    window.engine = await WebCrypto.open(window.owner);
    await window.engine.ensureTrusted();
  }, {register,address,password});
  return page;
}
const timer = setTimeout(() => { console.error("History test timeout"); void browser.close(); }, 180000);
try {
  const a = await device(true);
  console.log("phase: source initialized");
  const fixture = await a.evaluate(async () => {
    const cipher = await window.engine.encrypt('synthetic-room-399', [window.owner], 'synthetic-history-content');
    const keys = JSON.parse(await window.engine.machine.exportRoomKeys(() => true));
    const copies = Array.from({length:400}, (_, index) => ({...keys[0], room_id:`!synthetic-room-${index}:lowan.local`}));
    await window.engine.machine.importRoomKeys(JSON.stringify(copies), () => {});
    return {cipher, owner:window.owner};
  });
  console.log("phase: source fixture ready");
  assert.equal(await a.evaluate(() => window.engine.trustState), 'trusted', 'the first device of an account needs no email code');
  const b = await device(false);
  assert.equal(await b.evaluate(async cipher => (await window.engine.decryptStatus('synthetic-room-399', window.owner, cipher)).problem, fixture.cipher), 'missing-key');
  // 2台目は、メールのコードを確認するまで鍵を公開できない（Rules が断る）。
  assert.equal(await b.evaluate(() => window.engine.trustState), 'needed', 'a second device must verify by email');
  const publish = () => b.evaluate(async () => {
    try {
      await window.fs.setDoc(window.fs.doc(window.db, 'users', window.owner, 'cryptoDevices', window.engine.device), { deviceId: window.engine.device, json: JSON.stringify({ keys: { ['curve25519:' + window.engine.device]: window.engine.machine.identityKeys.curve25519.toBase64() } }), updatedAt: window.fs.serverTimestamp() });
      return 'allowed';
    } catch (error) { return error.code; }
  });
  assert.equal(await publish(), 'permission-denied', 'an unverified device cannot publish its keys');
  assert.equal((await b.evaluate(() => window.engine.submitDeviceCode('111111'))).verified, false);
  assert.equal(await publish(), 'permission-denied', 'a wrong code does not unlock publishing');
  console.log("phase: second device waits for the email code");
  // 送り元は、2台目が確認を済ませる前から待ち受けている。
  await a.evaluate(async () => {
    const original = window.engine.sendToDevice.bind(window.engine);
    window.transfers = 0; window.encryptedOnly = true;
    window.engine.sendToDevice = async (body, type) => {
      const data = JSON.parse(body), messages = data.messages || data;
      for (const devices of Object.values(messages)) for (const content of Object.values(devices)) {
        window.transfers++;
        window.encryptedOnly &&= type === 'm.room.encrypted' && !!content.ciphertext && !('part' in content) && !('password' in content);
      }
      return original(body, type);
    };
    await window.engine.startHistorySync();
  });
  await a.waitForTimeout(3000);
  assert.equal(await a.evaluate(() => window.transfers), 0, 'nothing is exported to a device that has not verified');
  // コードが合って初めて鍵を公開し、履歴を要求できる。
  assert.equal((await b.evaluate(() => window.engine.submitDeviceCode('000000'))).verified, true);
  assert.equal(await b.evaluate(() => window.engine.trustState), 'trusted');
  await b.evaluate(() => window.engine.startHistorySync());
  console.log("phase: target requested history after verification");
  let opened = null;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline && opened !== 'synthetic-history-content') {
    opened = await b.evaluate(cipher => window.engine.decrypt('synthetic-room-399', window.owner, cipher), fixture.cipher);
    if (opened !== 'synthetic-history-content') await b.waitForTimeout(100);
  }
  assert.equal(opened, 'synthetic-history-content');
  console.log('METRIC: encrypted history envelopes', await a.evaluate(() => window.transfers));
  assert.ok(await a.evaluate(() => window.transfers) >= 2, 'large exported history is transferred in multiple encrypted chunks');
  assert.equal(await a.evaluate(() => window.encryptedOnly), true);
  const metadata = await b.evaluate(async () => {
    const rows = await window.fs.getDocs(window.fs.query(window.fs.collection(window.db,'users',window.owner,'settings'),window.fs.where('kind','==','history-sync-v1')));
    return rows.docs.map(row => Object.keys(row.data()).sort());
  });
  for (const fields of metadata) assert.deepEqual(fields,['createdAt','curve25519','device','kind','request']);
  const stranger = await device(true, `stranger-${Date.now()}@example.test`);
  assert.equal(await stranger.evaluate(async owner => {
    try { await window.fs.getDocs(window.fs.collection(window.db,'users',owner,'settings')); return false; }
    catch (error) { return error.code === 'permission-denied'; }
  }, fixture.owner), true);
  console.log('PASS: email-code gate, delayed source activation, multi-chunk SDK key export, encrypted transport only, private metadata and outsider rejection.');
} finally { clearTimeout(timer); await browser.close(); }
