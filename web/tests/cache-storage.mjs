import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = 'http://127.0.0.1:5173/rinowa/app/';
const firebase = await (await fetch(`${base}src/firebase.ts`)).text();
const authModule = firebase.match(/"([^"\n]*firebase_auth\.js[^"\n]*)"/)[1];
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const errors = [];
try {
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/src/main.tsx', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
  await page.goto(base);
  const uid = await page.evaluate(async authModule => {
    const { auth } = await import('/rinowa/app/src/firebase.ts');
    if (!auth.emulatorConfig) throw new Error('Synthetic local account only');
    return (await (await import(authModule)).signInAnonymously(auth)).user.uid;
  }, authModule);
  await page.evaluate(async uid => {
    const { saveThread, loadThread, savePreview } = await import('/rinowa/app/src/threadCache.ts');
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: `synthetic-${i}`, senderId: 'synthetic-peer', sentAt: i + 1, kind: 'enc', content: { t: 'text', b: `Fixture ${i}` } }));
    await saveThread(uid, 'recent-room', [...rows.reverse(), { id: 'pending', senderId: uid, sentAt: 201, kind: 'enc', localWrite: true, content: { t: 'text', b: 'Pending' } }]);
    const recent = await loadThread(uid, 'recent-room');
    if (recent.length !== 60 || recent[0].id !== 'synthetic-140' || recent.at(-1).id !== 'synthetic-199') throw new Error('Recent readable cache is not bounded or ordered');
    if ((await loadThread('different-synthetic-owner', 'recent-room')).length) throw new Error('Cross-account history');
    await savePreview(uid, 'recent-room', { at: 200, text: 'Synthetic latest preview', senderId: 'synthetic-peer' });
  }, uid);
  console.log('PASS recent history retains exactly the latest 60 readable rows, excludes pending writes and isolates accounts.');
  const media = await page.evaluate(async () => {
    const { sealMedia, digest, base64 } = await import('/rinowa/app/src/media.ts');
    const plain = new TextEncoder().encode('Synthetic image bytes for cache verification');
    const key = crypto.getRandomValues(new Uint8Array(32)), sealed = await sealMedia(plain, key);
    return { id: await digest(sealed), key: base64(key), sealed: Array.from(sealed), text: new TextDecoder().decode(plain) };
  });
  let requests = 0;
  await page.route('**/media_get.php?**', route => { requests++; return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.from(media.sealed) }); });
  for (let i = 0; i < 2; i++) assert.equal(await page.evaluate(async media => {
    const { fetchMedia } = await import('/rinowa/app/src/media.ts');
    return new TextDecoder().decode(await fetchMedia(media.id, media.key));
  }, media), media.text);
  assert.equal(requests, 1);
  await page.reload();
  await page.evaluate(async ({ uid, authModule }) => {
    const { auth } = await import('/rinowa/app/src/firebase.ts');
    await auth.authStateReady();
    if (auth.currentUser?.uid !== uid) throw new Error('Fixture session was not restored');
    const { loadThread, loadPreviews } = await import('/rinowa/app/src/threadCache.ts');
    if ((await loadThread(uid, 'recent-room')).length !== 60) throw new Error('History lost on cold reload');
    if ((await loadPreviews(uid))['recent-room']?.text !== 'Synthetic latest preview') throw new Error('Latest preview lost on cold reload');
  }, { uid, authModule });
  await page.route('**/media_get.php?**', route => { requests++; return route.abort(); });
  assert.equal(await page.evaluate(async media => {
    const { fetchMedia } = await import('/rinowa/app/src/media.ts');
    return new TextDecoder().decode(await fetchMedia(media.id, media.key));
  }, media), media.text);
  assert.equal(requests, 1, 'Cold reload reuses encrypted media without a server request');
  console.log('PASS history and encrypted media survive cold reload; a cached attachment opens with its network endpoint blocked.');
  await page.evaluate(async uid => {
    const { saveMediaCache, readMediaCache } = await import('/rinowa/app/src/mediaCache.ts');
    const gb = 1024 ** 3;
    Object.defineProperty(navigator.storage, 'estimate', { configurable: true, value: async () => window.syntheticEstimate });
    window.syntheticEstimate = { quota: 10 * gb, usage: gb };
    await saveMediaCache(uid, 'adaptive-fixture', 'perm', new Uint8Array(1024));
    if (!await readMediaCache(uid, 'adaptive-fixture', 'perm')) throw new Error('Available storage did not permit reuse');
    window.syntheticEstimate = { quota: 10 * gb, usage: 9.99 * gb };
    await saveMediaCache(uid, 'no-room-fixture', 'perm', new Uint8Array(1024));
    if (await readMediaCache(uid, 'adaptive-fixture', 'perm') || await readMediaCache(uid, 'no-room-fixture', 'perm')) throw new Error('Shrinking storage did not clear disposable cache');
    window.syntheticEstimate = { quota: 100 * gb, usage: gb };
  }, uid);
  console.log('PASS automatic photo/video budget responds to available and used browser storage; low headroom evicts copies and stops persistence.');
  await page.evaluate(async ({ uid, media }) => {
    const { loadThread, saveThread, loadPreviews } = await import('/rinowa/app/src/threadCache.ts');
    const { readMediaCache, saveMediaCache } = await import('/rinowa/app/src/mediaCache.ts');
    if (await readMediaCache('different-synthetic-owner', media.id, 'perm')) throw new Error('Cross-account media');
    await saveMediaCache(uid, 'oversized-fixture', 'perm', new Uint8Array(33 * 1024 * 1024));
    if (await readMediaCache(uid, 'oversized-fixture', 'perm')) throw new Error('Oversized media was persisted');
    for (let i = 0; i < 33; i++) await saveThread(uid, `room-${i}`, [{ id: `row-${i}`, senderId: uid, sentAt: i + 1, kind: 'text', text: 'Synthetic' }]);
    if ((await loadThread(uid, 'recent-room')).length || !(await loadThread(uid, 'room-32')).length) throw new Error('Thread eviction did not keep recent data');
    if ((await loadPreviews(uid))['recent-room']?.text !== 'Synthetic latest preview' || Object.keys(await loadPreviews('different-synthetic-owner')).length) throw new Error('Latest preview was evicted with thread history or leaked to another account');
    const { retireAccount, eraseAccountStorage } = await import('/rinowa/app/src/accountStorage.ts');
    const { stopLocalFirestore } = await import('/rinowa/app/src/firebase.ts');
    await retireAccount(uid); await stopLocalFirestore(); await eraseAccountStorage(uid);
    for (const [name, store] of [['rinowa-threads', 'threads'], ['rinowa-threads', 'previews'], ['rinowa-media-cache', 'files'], ['rinowa-media-cache', 'metadata']]) {
      const db = await new Promise((resolve, reject) => { const request = indexedDB.open(name); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      const keys = await new Promise((resolve, reject) => { const request = db.transaction(store).objectStore(store).getAllKeys(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      db.close();
      if (keys.some(key => JSON.parse(key)[0] === uid)) throw new Error(`Owned data remained in ${name}`);
    }
    let rejected = false; try { await saveThread(uid, 'late-write', [{ id: 'late', senderId: uid, sentAt: 1, kind: 'text', text: 'Synthetic' }]); } catch { rejected = true; }
    if (!rejected) throw new Error('A delayed write recreated retired history');
  }, { uid, media });
  console.log('PASS cache limits, eviction, account deletion and delayed-write retirement barrier.');
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
