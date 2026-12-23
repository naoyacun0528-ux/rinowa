import { browserExecutable } from './browser.mjs';
// エミュレーターと作り物の内容だけ。メール・通知・本物のアカウントには触れない。
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const base = 'http://127.0.0.1:5173/app/';
const source = await (await fetch(base + 'src/firebase.ts')).text();
const deps = Object.fromEntries(['auth', 'firestore'].map(name => [name, source.match(new RegExp(`"([^"\\n]*firebase_${name}\\.js[^"\\n]*)"`))[1]]));
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const page = await browser.newPage();
  await page.route('**/src/main.tsx', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
  await page.goto(base);
  await page.evaluate(async deps => {
    const { auth, db } = await import('/app/src/firebase.ts');
    if (!auth.emulatorConfig) throw Error('Emulator required');
    const user = (await (async sdk => (await import('/app/tests/verifiedDevice.mjs')).asVerifiedDevice(auth, sdk.signInWithCredential(auth, sdk.GoogleAuthProvider.credential(JSON.stringify({ sub: crypto.randomUUID(), email: `${crypto.randomUUID()}@example.test`, email_verified: true })))))(await import(deps.auth))).user;
    const sdk = await import(deps.firestore), room = `synthetic-delivery-${Date.now()}`;
    await sdk.setDoc(sdk.doc(db, 'conversations', room), { type: 'direct', title: 'Fixture', memberIds: [user.uid, 'synthetic-peer'], acceptedBy: [user.uid], createdAt: sdk.serverTimestamp(), updatedAt: sdk.serverTimestamp(), lastMessageAt: sdk.serverTimestamp(), lastMessage: null });
    window.fixture = { sdk, db, user, room };
    const { commitMessage } = await import('/app/src/messageCommit.ts');
    const row = { id: 'synthetic-message', owner: user.uid, conversation: room, members: [user.uid, 'synthetic-peer'], content: { t: 'sticker', id: 'synthetic-sticker' }, sentAt: Date.now(), ciphertext: 'synthetic-sealed-payload', delivery: 'sending' };
    const at = await commitMessage(row, new AbortController().signal);
    const document = await sdk.getDocFromServer(sdk.doc(db, 'conversations', room, 'messages', row.id));
    const conversation = await sdk.getDocFromServer(sdk.doc(db, 'conversations', room));
    if (at !== document.data().sentAt.toMillis() || conversation.data().lastMessage.senderId !== user.uid) throw Error('Atomic commit was not confirmed');
    // 届いていたのに返事だけ失った送信は、やり直すと「送信済み」になる。中身は書き換わらず、時刻も変わらない。
    if (await commitMessage({ ...row, ciphertext: 'synthetic-replacement' }, new AbortController().signal) !== at) throw Error('Resent message changed its time');
    if ((await sdk.getDocFromServer(document.ref)).data().ciphertext !== row.ciphertext) throw Error('Duplicate send replaced the message');
    let rejected = false;
    const controller = new AbortController(); controller.abort();
    try { await commitMessage({ ...row, id: 'synthetic-aborted' }, controller.signal); } catch { /* Expected. */ }
    if ((await sdk.getDocFromServer(sdk.doc(db, 'conversations', room, 'messages', 'synthetic-aborted'))).exists()) throw Error('Cancelled send persisted');
    rejected = false;
    try { await commitMessage({ ...row, id: 'synthetic-forbidden', conversation: 'synthetic-no-membership' }, new AbortController().signal); } catch { rejected = true; }
    if (!rejected) throw Error('Non-member send accepted');
    const cache = await import('/app/src/threadCache.ts');
    await cache.saveReadPositions(user.uid, room, { 'synthetic-peer': 8000 });
    await cache.saveReadPositions(user.uid, room, { 'synthetic-peer': 5000 });
    await cache.saveReadPositions('synthetic-other-account', room, { 'synthetic-peer': 9000 });
    localStorage.setItem('synthetic-fixture', JSON.stringify({ owner: user.uid, room }));
    const outbox = await import('/app/src/outbox.ts');
    await outbox.updateOutbox(user.uid, () => [{ ...row, acknowledgedAt: at, notificationPending: true }]);
  }, deps);
  console.log('PASS REST commit uses participant Rules, confirms atomic message/preview, keeps a resent message unchanged, rejects non-member/pre-aborted sends.');
  await page.reload();
  await page.evaluate(async () => {
    const { owner, room } = JSON.parse(localStorage.getItem('synthetic-fixture'));
    const cache = await import('/app/src/threadCache.ts');
    if ((await cache.loadReadPositions(owner, room))['synthetic-peer'] !== 8000) throw Error('Cold receipt regressed or was lost');
    if ((await cache.loadReadPositions('synthetic-other-account', room))['synthetic-peer'] !== 9000) throw Error('Account receipt scopes mixed');
    const { loadOutbox } = await import('/app/src/outbox.ts');
    const job = (await loadOutbox(owner))[0];
    if (!job.acknowledgedAt || !job.notificationPending) throw Error('Notification-only retry state lost on restart');
    const { WebCrypto } = await import('/app/src/crypto.ts');
    const push = await import('/app/src/pushStorage.ts');
    const engine = Object.create(WebCrypto.prototype);
    engine.uid = owner; engine.exclusive = async operation => operation(); engine.machine = { exportRoomKeys: async () => 'synthetic-notification-export' };
    await push.setPushPreferences(owner, true, true); await engine.cacheNotificationKeys();
    if (!(await push.pushSettings(owner)).sealed) throw Error('No notification keys saved');
    await push.setPushPreferences(owner, false, false); await push.setPushPreferences(owner, true, true);
    await engine.cacheNotificationKeys();
    if (!(await push.pushSettings(owner)).sealed) throw Error('Off/on lost notification keys despite unchanged SDK export');
    await push.setPushPreferences(owner, true, false); await engine.cacheNotificationKeys();
    if ((await push.pushSettings(owner)).sealed) throw Error('Body-off recreated notification keys');
    const account = await import('/app/src/accountStorage.ts');
    await (await import('/app/src/firebase.ts')).stopLocalFirestore();
    await account.retireAccount(owner); await account.eraseAccountStorage(owner);
    let rejected = false; try { await cache.saveReadPositions(owner, room, { 'synthetic-peer': 9999 }); } catch { rejected = true; }
    if (!rejected || (await cache.loadReadPositions('synthetic-other-account', room))['synthetic-peer'] !== 9000) throw Error('Erasure did not block delayed receipt writes or removed another account');
  });
  console.log('PASS encrypted receipt/outbox state survives reload, monotonic account isolation, retirement blocks late writes, notification off/on refreshes keys and body-off removes them.');
  assert.equal(await page.evaluate(() => true), true);
} finally { await browser.close(); }
