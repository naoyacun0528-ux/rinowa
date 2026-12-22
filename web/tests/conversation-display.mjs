import { testOutput, testOutputURL } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
const base = 'http://127.0.0.1:5173/app/';
const currentVersion = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
const source = await (await fetch(`${base}src/firebase.ts`)).text();
const deps = Object.fromEntries(['auth', 'firestore'].map(name => [name, source.match(new RegExp(`"([^"\\n]*firebase_${name}\\.js[^"\\n]*)"`))[1]]));
const main = await (await fetch(`${base}src/main.tsx`)).text();
for (const name of ['react', 'react-dom_client']) deps[name] = main.match(new RegExp(`"([^"\\n]*/${name}\\.js[^"\\n]*)"`))[1];
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const pages = await Promise.all([browser.newPage(), browser.newPage({ viewport: { width: 390, height: 844 } })]);
  const ids = [];
  for (const [index, page] of pages.entries()) {
    await page.route('**/src/main.tsx', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
    await page.goto(base);
    ids.push(await page.evaluate(async ({ index, deps }) => {
      window.deps = deps;
      const { auth, db } = await import('/app/src/firebase.ts');
      if (!auth.emulatorConfig) throw new Error('Synthetic test requires the Auth emulator');
      const { signInWithCredential, GoogleAuthProvider } = await import(deps.auth);
      const { doc, setDoc } = await import(deps.firestore);
      const { WebCrypto } = await import('/app/src/crypto.ts');
      const user = (await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: crypto.randomUUID(), email: `${crypto.randomUUID()}@example.test`, email_verified: true })))).user;
      await setDoc(doc(db, 'users', user.uid), { displayName: `Synthetic display ${index}`, inviteCode: 'SYNTHETIC' });
      localStorage.setItem(`rinowa-setup-step:${user.uid}`, 'done');
      window.engine = await WebCrypto.open(user.uid); await window.engine.ensureTrusted(); await window.engine.pump();
      return user.uid;
    }, { index, deps }));
  }
  const rooms = [`display-normal-${Date.now()}`, `display-split-${Date.now()}`];
  await pages[0].evaluate(async ({ ids, rooms }) => {
    const { db } = await import('/app/src/firebase.ts');
    const { doc, setDoc, Timestamp } = await import(window.deps.firestore);
    const start = Date.now() - 60000;
    for (const [index, room] of rooms.entries()) {
      await setDoc(doc(db, 'conversations', room), { type: 'group', title: `Synthetic room ${index}`, memberIds: ids, acceptedBy: [ids[0]], lastMessageAt: Timestamp.fromMillis(start), lastMessage: null });
      const count = index ? 28 : 1;
      for (let n = 0; n < count; n++) {
        const body = n === count - 1 ? `Synthetic latest ${index}` : 'Synthetic wrapping fixture '.repeat(15);
        const ciphertext = await window.engine.encrypt(room, ids, JSON.stringify({ t: 'text', b: body }));
        await setDoc(doc(db, 'conversations', room, 'messages', `fixture-${n}`), { senderId: ids[0], kind: 'enc', ciphertext, sentAt: Timestamp.fromMillis(start + n * 100), reactions: {} });
      }
      // Android はメッセージのあとに要約を書く。要約の時刻のほうが後になる。
      await setDoc(doc(db, 'conversations', room), { lastMessageAt: Timestamp.fromMillis(start + (count - 1) * 100 + (index ? 500 : 0)), lastMessage: { preview: '🔒 メッセージ', kind: 'enc', senderId: ids[0] } }, { merge: true });
    }
  }, { ids, rooms });
  const page = pages[1];
  await page.evaluate(async ({ uid, rooms }) => {
    const { db } = await import('/app/src/firebase.ts');
    const { doc, updateDoc, arrayUnion } = await import(window.deps.firestore);
    for (const room of rooms) await updateDoc(doc(db, 'conversations', room), { acceptedBy: arrayUnion(uid) });
    await window.engine.receive(); window.engine.close();
  }, { uid: ids[1], rooms });
  await page.unroute('**/src/main.tsx');
  await page.evaluate(async () => {
    const { WebCrypto } = await import('/app/src/crypto.ts');
    const decrypt = WebCrypto.prototype.decryptStatus;
    // 暗号化は変えずに、少しずつ読める状態にする順番を毎回同じにする。
    WebCrypto.prototype.decryptStatus = async function(...args) { await new Promise(resolve => setTimeout(resolve, 30)); return decrypt.apply(this, args); };
    await import(`/app/src/main.tsx?fixture=${Date.now()}`);
  });
  for (let i = 0; i < 2; i++) await page.locator('.chat-preview').filter({ hasText: `Synthetic latest ${i}` }).waitFor();
  assert.equal(await page.locator('.chat-preview').filter({ hasText: '読み込み中' }).count(), 0);
  console.log('PASS equal and later summary timestamps both display the actual latest decrypted preview.');
  await page.getByRole('button', { name: /Synthetic room 1/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.pending-message').length === 0 && document.querySelectorAll('.message-row').length === 28);
  const gap = () => page.locator('.messages').evaluate(list => list.scrollHeight - list.clientHeight - list.scrollTop);
  await page.waitForFunction(() => { const list = document.querySelector('.messages'); return list && list.scrollHeight - list.clientHeight - list.scrollTop < 2; });
  assert.ok(await gap() < 2);
  // 最後のメッセージIDは同じまま、画像や文の読み込みのように後から高さが増える。
  await page.locator('.messages .bubble').last().evaluate(bubble => { const extra = document.createElement('div'); extra.style.height = '280px'; extra.dataset.syntheticExpansion = 'true'; bubble.append(extra); });
  await page.waitForFunction(() => { const list = document.querySelector('.messages'); return list.scrollHeight - list.clientHeight - list.scrollTop < 2; });
  console.log('PASS cold progressive hydration and delayed size changes remain at the latest message.');
  await page.locator('.messages').hover(); await page.mouse.wheel(0, -550);
  await page.waitForFunction(() => { const list = document.querySelector('.messages'); return list.scrollHeight - list.clientHeight - list.scrollTop > 250; });
  const oldTop = await page.locator('.messages').evaluate(list => list.scrollTop);
  await page.locator('.messages .bubble').last().evaluate(bubble => { bubble.querySelector('[data-synthetic-expansion]').style.height = '560px'; });
  await page.waitForFunction(() => document.querySelector('[data-synthetic-expansion]').getBoundingClientRect().height === 560);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(Math.abs(await page.locator('.messages').evaluate(list => list.scrollTop) - oldTop) < 2, 'Reading history must not jump to the bottom');
  await page.getByRole('button', { name: '戻る', exact: true }).click();
  await page.getByRole('button', { name: /Synthetic room 0/ }).click();
  await page.getByRole('button', { name: '戻る', exact: true }).click();
  await page.getByRole('button', { name: /Synthetic room 1/ }).click();
  await page.waitForFunction(() => { const list = document.querySelector('.messages'); return list && list.scrollHeight > list.clientHeight && list.scrollHeight - list.clientHeight - list.scrollTop < 2; });
  console.log('PASS reading history keeps its position; reopening or changing conversations opens at the bottom.');
  // 復元して読めるようになった会話は、一覧にも反映する。別に動いている
  // SDK の表示用の処理が、その古い暗号文をまだ開けなくても。
  await pages[0].evaluate(async room => {
    const reactModule = await import(window.deps.react);
    const React = reactModule.default || reactModule;
    const rootModule = await import(window.deps['react-dom_client']);
    const createRoot = rootModule.createRoot || rootModule.default.createRoot;
    const { useChatPreviews } = await import('/app/src/chatPreviews.ts');
    const { auth } = await import('/app/src/firebase.ts');
    const engine = { decryptStatus: async () => { window.previewAttempted = true; return { plaintext: null, problem: 'missing-key' }; } };
    const chats = [{ id: room, lastAt: Date.now(), preview: '🔒 メッセージ' }];
    function Fixture() { const previews = useChatPreviews(auth.currentUser.uid, chats, engine); return React.createElement('output', { id: 'preview-fixture' }, previews[room]?.text || 'pending'); }
    createRoot(document.getElementById('root')).render(React.createElement(Fixture));
  }, rooms[0]);
  await pages[0].waitForFunction(() => window.previewAttempted === true);
  await pages[0].getByText('pending', { exact: true }).waitFor();
  await pages[0].evaluate(async room => {
    const { auth, db } = await import('/app/src/firebase.ts');
    const { doc, getDoc } = await import(window.deps.firestore);
    const { saveThread } = await import('/app/src/threadCache.ts');
    const data = (await getDoc(doc(db, 'conversations', room, 'messages', 'fixture-0'))).data();
    const opened = await window.engine.decryptStatus(room, data.senderId, data.ciphertext);
    await saveThread(auth.currentUser.uid, room, [{ id: 'fixture-0', senderId: data.senderId, kind: 'enc', ciphertext: data.ciphertext, sentAt: data.sentAt.toMillis(), content: JSON.parse(opened.plaintext) }]);
  }, rooms[0]);
  await pages[0].locator('#preview-fixture').filter({ hasText: 'Synthetic latest 0' }).waitFor();
  console.log('PASS a matching restored thread refreshes the preview without showing an older message or needing a reload.');
  await page.getByRole('button', { name: '戻る', exact: true }).click();
  await page.getByRole('button', { name: 'アカウント', exact: true }).click();
  await page.getByRole('button', { name: 'バージョン', exact: false }).click();
  await page.getByRole('heading', { name: 'バージョン', exact: true }).waitFor();
  await page.getByText(`Web ${currentVersion}`, { exact: true }).waitFor();
  await page.getByRole('button', { name: 'アップデートを確認' }).click();
  await page.getByRole('status').filter({ hasText: '最新のバージョンです' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'アップデートする', exact: true }).count(), 0);
  await mkdir(testOutputURL(import.meta.url), { recursive: true });
  await page.screenshot({ path: testOutput(import.meta.url, 'version-current.png') });
  await page.context().setOffline(true);
  await page.getByRole('button', { name: 'アップデートを確認' }).click();
  await page.getByRole('alert').filter({ hasText: '確認できませんでした' }).waitFor();
  await page.context().setOffline(false);
  await page.getByRole('button', { name: '← 戻る', exact: true }).click();
  await page.getByRole('heading', { name: 'アカウント', exact: true }).waitFor();
  console.log('PASS account version settings navigation, accurate current-version check, no extra update button, and offline failure state.');
} finally { await browser.close(); }
