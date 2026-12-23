import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = 'http://127.0.0.1:5173/app/';
const source = await (await fetch(`${base}src/firebase.ts`)).text();
const deps = Object.fromEntries(['auth', 'firestore'].map(name => [name, source.match(new RegExp(`"([^"\\n]*firebase_${name}\\.js[^"\\n]*)"`))[1]]));
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const page = await browser.newPage();
  await page.route('**/src/main.tsx', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
  await page.goto(base);
  let listens = 0;
  page.on('request', request => { if (request.url().includes('/Listen/channel')) listens++; });
  await page.evaluate(async deps => {
    const { auth, db } = await import('/app/src/firebase.ts');
    const { signInWithCredential, GoogleAuthProvider } = await import(deps.auth);
    const sdk = await import(deps.firestore);
    const user = (await (await import('/app/tests/verifiedDevice.mjs')).asVerifiedDevice(auth, signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: crypto.randomUUID(), email: `${crypto.randomUUID()}@example.test`, email_verified: true }))))).user;
    const room = `receipt-fixture-${Date.now()}`;
    await sdk.setDoc(sdk.doc(db, 'conversations', room), { type: 'direct', title: 'Synthetic receipts', memberIds: [user.uid, 'synthetic-receipt-peer'], acceptedBy: [user.uid], createdAt: sdk.serverTimestamp(), updatedAt: sdk.serverTimestamp(), lastMessageAt: sdk.serverTimestamp(), lastMessage: null });
    window.receiptFixture = { user, sdk, db, room, reference: sdk.doc(db, 'conversations', room, 'reads', user.uid), helper: (await import('/app/src/readReceipt.ts')).advanceReadReceipt };
  }, deps);
  const before = listens;
  const elapsed = await page.evaluate(async () => {
    const { reference, helper } = window.receiptFixture;
    const start = performance.now(); await helper(reference, 5000); return performance.now() - start;
  });
  assert.equal(listens, before, 'Fast receipt must not open a preliminary document read');
  assert.equal(await page.evaluate(async () => { const { sdk, reference } = window.receiptFixture; return (await sdk.getDocFromServer(reference)).data().lastReadAt.toMillis(); }), 5000);
  console.log(`PASS first receipt uses write only, no preliminary document read (${Math.round(elapsed)}ms in local emulator; not a device/network benchmark).`);
  await page.evaluate(async () => {
    const { sdk, reference, helper } = window.receiptFixture;
    await helper(reference, 8000);
    await helper(reference, 6000); // 古い書き込みが断られたことを成功とみなすのは、サーバーで確かめてから。
    if ((await sdk.getDocFromServer(reference)).data().lastReadAt.toMillis() !== 8000) throw Error('regressed receipt');
    await helper(reference, 8000);
    await Promise.all([12000, 10000, 11000].map(at => helper(reference, at)));
    if ((await sdk.getDocFromServer(reference)).data().lastReadAt.toMillis() !== 12000) throw Error('concurrent receipt regressed');
    await sdk.deleteDoc(reference);
  });
  console.log('PASS equal and concurrent multi-device writes preserve the furthest receipt; stale write fallback confirms the server position; deletion remains allowed.');
  await page.evaluate(async () => {
    const { sdk, helper, db, user } = window.receiptFixture;
    let denied = false;
    try { await helper(sdk.doc(db, 'conversations', 'fixture-no-membership', 'reads', user.uid), 5000); }
    catch { denied = true; }
    if (!denied) throw Error('authorization failure was mistaken for a superseded receipt');
  });
  console.log('PASS actual authorization failure propagates instead of becoming a successful receipt.');
} finally { await browser.close(); }
