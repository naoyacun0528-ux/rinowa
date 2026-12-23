import { browserExecutable } from './browser.mjs';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
const base = 'http://127.0.0.1:5173/app/';
const moduleSource = await (await fetch(`${base}src/firebase.ts`)).text();
const mainSource = await (await fetch(`${base}src/main.tsx`)).text();
const dependency = (source, name) => source.match(new RegExp(`"([^"\\n]*${name}\\.js[^"\\n]*)"`))[1];
const deps = { auth: dependency(moduleSource, 'firebase_auth'), firestore: dependency(moduleSource, 'firebase_firestore'), react: dependency(mainSource, 'react'), root: dependency(mainSource, 'react-dom_client') };
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const pages = await Promise.all([browser.newPage(), browser.newPage()]);
  for (const page of pages) {
    await page.route('**/src/main.tsx', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
    await page.goto(base);
    await page.evaluate(deps => { window.firebaseDeps = deps; }, deps);
  }
  const ids = [];
  for (const [index, page] of pages.entries()) ids.push(await page.evaluate(async index => {
    const { auth, db } = await import('/app/src/firebase.ts');
    const { signInWithCredential, GoogleAuthProvider } = await import(window.firebaseDeps.auth);
    const { doc, setDoc, serverTimestamp } = await import(window.firebaseDeps.firestore);
    const { WebCrypto } = await import('/app/src/crypto.ts');
    const user = (await (await import('/app/tests/verifiedDevice.mjs')).asVerifiedDevice(auth, signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: crypto.randomUUID(), email: `${crypto.randomUUID()}@example.test`, email_verified: true }))))).user;
    await setDoc(doc(db, 'users', user.uid), { displayName: `Synthetic ${index}`, photoUrl: null, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    window.engine = await WebCrypto.open(user.uid); await window.engine.ensureTrusted(); await window.engine.pump();
    return user.uid;
  }, index));
  const room = `synthetic-${Date.now()}`;
  const ciphertext = await pages[0].evaluate(async ({ ids, room }) => {
    const { db } = await import('/app/src/firebase.ts');
    const { doc, setDoc, serverTimestamp } = await import(window.firebaseDeps.firestore);
    await setDoc(doc(db, 'conversations', room), { type: 'direct', title: null, memberIds: ids, acceptedBy: [ids[0]], createdAt: serverTimestamp(), updatedAt: serverTimestamp(), lastMessageAt: serverTimestamp(), lastMessage: null });
    return window.engine.encrypt(room, ids, JSON.stringify({ t: 'text', b: 'Synthetic delivery fixture' }));
  }, { ids, room });
  const opened = await pages[1].evaluate(async ({ sender, room, ciphertext }) => { await window.engine.receive(); return window.engine.decryptStatus(room, sender, ciphertext); }, { sender: ids[0], room, ciphertext });
  assert.equal(JSON.parse(opened.plaintext).b, 'Synthetic delivery fixture');
  // 実際の鍵の問い合わせを止めておく。その返事を待っている間も、
  // 既存のメッセージの復号は終わらなければならない。
  const timings = await pages[0].evaluate(async ({ ids, room, ciphertext }) => {
    let release, entered;
    const gate = new Promise(resolve => { release = resolve; });
    const waiting = new Promise(resolve => { entered = resolve; });
    const original = window.engine.queryKeys.bind(window.engine);
    window.engine.queryKeys = async body => { entered(); await gate; return original(body); };
    window.engine.prepared.clear();
    const preparation = window.engine.prepareRoom(room, ids);
    await waiting;
    const start = performance.now();
    const result = await window.engine.decryptStatus(room, ids[0], ciphertext);
    const elapsed = performance.now() - start;
    release(); await preparation;
    return { readable: !!result.plaintext, elapsed };
  }, { ids, room, ciphertext });
  assert.equal(timings.readable, true); assert.ok(timings.elapsed < 1000);
  console.log('PASS real SDK encrypted delivery and decryption during a held key-query response.');
  const cache = await pages[1].evaluate(async ({ uid, sender, room, ciphertext }) => {
    const { saveThread, loadThread } = await import('/app/src/threadCache.ts');
    await saveThread(uid, room, [{ id: 'fixture', senderId: sender, kind: 'enc', ciphertext, sentAt: 1, content: { t: 'text', b: 'Synthetic delivery fixture' } }]);
    const rows = await loadThread(uid, room), other = await loadThread('different-owner', room);
    const record = await new Promise((resolve, reject) => { const req = indexedDB.open('rinowa-threads'); req.onsuccess = () => { const db = req.result; const r = db.transaction('threads').objectStore('threads').get(JSON.stringify([uid, room])); r.onsuccess = () => { resolve(r.result); db.close(); }; }; req.onerror = () => reject(req.error); });
    window.engine.close();
    return { readable: rows[0].content.b === 'Synthetic delivery fixture', isolated: other.length === 0, nonExportable: !record.key.extractable, sealed: !new TextDecoder().decode(record.sealed).includes('Synthetic delivery fixture') };
  }, { uid: ids[1], sender: ids[0], room, ciphertext });
  assert.deepEqual(cache, { readable: true, isolated: true, nonExportable: true, sealed: true });
  await pages[1].context().setOffline(true);
  const cold = await pages[1].evaluate(async ({ uid, sender, room, ciphertext }) => {
    const { WebCrypto } = await import('/app/src/crypto.ts');
    const start = performance.now(); const engine = await WebCrypto.open(uid);
    const result = await engine.decryptStatus(room, sender, ciphertext); const elapsed = performance.now() - start;
    engine.close(); return { readable: !!result.plaintext, elapsed };
  }, { uid: ids[1], sender: ids[0], room, ciphertext });
  assert.equal(cold.readable, true); assert.ok(cold.elapsed < 1000);
  await pages[1].context().setOffline(false);
  console.log('PASS protected owner-isolated thread cache and offline SDK reopen without network readiness.');
  await pages[1].evaluate(async () => {
    const React = await import(window.firebaseDeps.react);
    const rootModule = await import(window.firebaseDeps.root);
    const createRoot = rootModule.createRoot || rootModule.default.createRoot;
    const { ChatMessage } = await import('/app/src/ChatMessage.tsx');
    createRoot(document.getElementById('root')).render((React.createElement || React.default.createElement)(ChatMessage, { message: { id: 'pending', senderId: 'synthetic', missingKey: true }, outgoing: false, time: '', read: false, grouped: false, reactionOpen: false, animateArrival: false }));
  });
  await pages[1].getByRole('status').filter({ hasText: '読み込み中…' }).waitFor();
  assert.equal(await pages[1].getByText(/🔒|表示できません|開けません/).count(), 0);
  assert.equal(await pages[1].getByRole('button').count(), 0);
  console.log('PASS pending messages show loading with no lock/error flash or unreadable reply actions.');
  await pages[0].evaluate(async ({ room, ciphertext, sender }) => {
    const { db } = await import('/app/src/firebase.ts');
    const { doc, writeBatch, serverTimestamp } = await import(window.firebaseDeps.firestore);
    const batch = writeBatch(db);
    batch.set(doc(db, 'conversations', room, 'messages', 'fixture'), { senderId: sender, kind: 'enc', ciphertext, sentAt: serverTimestamp(), reactions: {} });
    batch.update(doc(db, 'conversations', room), { lastMessage: { preview: '🔒 メッセージ', senderId: sender, kind: 'enc', sentAt: serverTimestamp() }, lastMessageAt: serverTimestamp(), updatedAt: serverTimestamp() });
    await batch.commit();
  }, { room, ciphertext, sender: ids[0] });
  await pages[1].evaluate(async ({ uid, room }) => {
    const { db } = await import('/app/src/firebase.ts');
    const { doc, updateDoc, arrayUnion } = await import(window.firebaseDeps.firestore);
    await updateDoc(doc(db, 'conversations', room), { acceptedBy: arrayUnion(uid) });
    const { WebCrypto } = await import('/app/src/crypto.ts');
    const engine = await WebCrypto.open(uid);
    const { saveBackupSettings } = await import('/app/src/automaticBackup.ts');
    // 作り物の復旧の証拠は、この隔離したエミュレーターの試験でだけ使う。
    await saveBackupSettings(uid, { password: 'SyntheticBackup123!', enabled: true, lastSaved: Date.now(), verifiedAt: Date.now(), deviceKey: engine.fingerprint().key });
    await engine.close();
    // 初期設定の案内は済んだことにする。
    localStorage.setItem(`rinowa-setup-step:${uid}`, 'done');
  }, { uid: ids[1], room });
  await pages[1].unroute('**/src/main.tsx');
  const started = Date.now();
  await pages[1].goto(`${base}?conversation=${room}`);
  await pages[1].locator('.bubble').filter({ hasText: 'Synthetic delivery fixture' }).waitFor();
  assert.ok(Date.now() - started < 5000);
  await pages[1].locator('.chat-preview').filter({ hasText: 'Synthetic delivery fixture' }).waitFor();
  assert.equal(await pages[1].getByText(/🔒 メッセージ|メッセージを開けません/).count(), 0);
  await pages[1].getByRole('button', { name: 'アカウント', exact: true }).click();
  await pages[1].getByText(`Web ${version}`, { exact: true }).waitFor();
  await pages[1].getByRole('button', { name: /^通知/ }).click();
  assert.equal(await pages[1].getByRole('switch').count(), 2);
  console.log('PASS notification-URL cold entry, decrypted conversation preview and notification switches.');
} finally { await browser.close(); }
