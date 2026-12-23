import { browserExecutable } from './browser.mjs';
// 手元の作り物のアカウントだけ。SDK と取り消しの部分は本物を試す。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
const base = 'http://127.0.0.1:5173/app/';
const firebase = await (await fetch(base + 'src/firebase.ts')).text();
const authPath = firebase.match(/"([^"\n]*firebase_auth\.js[^"\n]*)"/)[1];
const firestorePath = firebase.match(/"([^"\n]*firebase_firestore\.js[^"\n]*)"/)[1];
const loaded = await fetch('http://127.0.0.1:8080/emulator/v1/projects/echo-cfe37:securityRules', {
  method: 'PUT', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') }] } }),
});
assert.equal(loaded.ok, true);
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const pages = [];
  for (let i = 0; i < 3; i++) {
    const context = await browser.newContext(); const page = await context.newPage();
    await page.route('**/src/main.tsx', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.goto(base);
    const uid = await page.evaluate(async ({ authPath, firestorePath }) => {
      const { auth, db } = await import('/app/src/firebase.ts');
      if (!auth.emulatorConfig) throw Error('Local emulator required');
      const sdk = await import(authPath);
      window.uid = (await (await import('/app/tests/verifiedDevice.mjs')).asVerifiedDevice(auth, sdk.signInWithCredential(auth, sdk.GoogleAuthProvider.credential(JSON.stringify({ sub: crypto.randomUUID(), email: `${crypto.randomUUID()}@example.test`, email_verified: true }))))).user.uid;
      window.fs = await import(firestorePath); window.db = db;
      window.cancel = await import('/app/src/retractMessage.ts');
      return window.uid;
    }, { authPath, firestorePath });
    pages.push({ page, uid });
  }
  const [sender, reader, unread] = pages;
  const conversation = 'synthetic-retraction-' + Date.now(), members = pages.map(row => row.uid);
  await sender.page.evaluate(async ({ conversation, members }) => {
    const fs = window.fs, db = window.db;
    await fs.setDoc(fs.doc(db, 'conversations', conversation), { type: 'group', title: 'Synthetic', memberIds: members, acceptedBy: [window.uid], createdAt: fs.serverTimestamp(), updatedAt: fs.serverTimestamp(), lastMessageAt: fs.serverTimestamp(), lastMessage: null });
    await fs.setDoc(fs.doc(db, 'conversations', conversation, 'messages', 'original'), { senderId: window.uid, kind: 'enc', ciphertext: 'synthetic-ciphertext', sentAt: fs.serverTimestamp(), reactions: {} });
  }, { conversation, members });
  await reader.page.evaluate(({ conversation }) => { const ids = window.cancel.loadViewed(window.uid, conversation); ids.add('original'); window.cancel.saveViewed(window.uid, conversation, ids); }, { conversation });
  await sender.page.evaluate(({ conversation, members }) => window.cancel.retractMessage(window.db, conversation, 'original', window.uid, members), { conversation, members });
  const initial = await reader.page.evaluate(async ({ conversation, sender }) => {
    const item = (await window.fs.getDocFromServer(window.fs.doc(window.db, 'conversations', conversation, 'messages', 'original'))).data();
    return { exists: !!item, hiddenForSender: !window.cancel.retractionVisible(sender, sender, item.retractedSeenBy, true), seenBy: item.retractedSeenBy,
      shownForReader: window.cancel.retractionVisible(window.uid, sender, item.retractedSeenBy, window.cancel.loadViewed(window.uid, conversation).has('original')) };
  }, { conversation, sender: sender.uid });
  assert.equal(initial.exists, true); assert.equal(initial.hiddenForSender, true); assert.deepEqual(initial.seenBy, []); assert.equal(initial.shownForReader, true);
  console.log('PASS: a delayed receipt preserves the cancellation for the actual reader, while initially hiding it from the sender.');
  await reader.page.evaluate(({ conversation }) => window.cancel.confirmViewedRetraction(window.db, conversation, 'original', window.uid), { conversation });
  const proof = await sender.page.evaluate(async ({ conversation }) => {
    const item = (await window.fs.getDocFromServer(window.fs.doc(window.db, 'conversations', conversation, 'messages', 'original'))).data();
    return { seenBy: item.retractedSeenBy, shown: window.cancel.retractionVisible(window.uid, window.uid, item.retractedSeenBy, false) };
  }, { conversation });
  assert.deepEqual(proof.seenBy, [reader.uid]); assert.equal(proof.shown, true);
  console.log('PASS: a delayed viewing acknowledgement synchronizes the mark to the sender.');
  const invisible = await unread.page.evaluate(async ({ conversation, sender }) => {
    const fs = window.fs;
    // あとから既読の位置が進んでも、見ていない取り消しを「取り消し」の印にしない。
    await fs.setDoc(fs.doc(window.db, 'conversations', conversation, 'reads', window.uid), { lastReadAt: fs.Timestamp.fromMillis(Date.now() + 1000) });
    const item = (await fs.getDocFromServer(fs.doc(window.db, 'conversations', conversation, 'messages', 'original'))).data();
    return !window.cancel.retractionVisible(window.uid, sender, item.retractedSeenBy, false);
  }, { conversation, sender: sender.uid });
  assert.equal(invisible, true);
  console.log('PASS: an unread group member sees no mark, including after advancing their read position.');
  await reader.page.reload();
  const durable = await reader.page.evaluate(async ({ reader, conversation }) => {
    const module = await import('/app/src/retractMessage.ts'); return module.loadViewed(reader, conversation).has('original');
  }, { reader: reader.uid, conversation });
  assert.equal(durable, true);
  console.log('PASS: local viewing proof survives a fresh page load and remains scoped to the account and conversation.');
} finally { await browser.close(); }
