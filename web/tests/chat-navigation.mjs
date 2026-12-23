import { testOutputURL } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import { appModule, seedMessage, seedRoom } from './accounts.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = 'http://127.0.0.1:5173/app/';
const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
const output = testOutputURL(import.meta.url);
await mkdir(output, { recursive: true });
const firebase = await (await fetch(`${base}src/firebase.ts`)).text();
const deps = Object.fromEntries(['auth', 'firestore'].map(name => [name, firebase.match(new RegExp(`"([^"\\n]*firebase_${name}\\.js[^"\\n]*)"`))[1]]));
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const errors = [];
try {
  const sender = await browser.newPage(), receiver = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const ids = [];
  for (const [index, page] of [sender, receiver].entries()) {
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/src/main.tsx', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
    await page.goto(base);
    ids.push(await page.evaluate(async ({ index, deps }) => {
      window.deps = deps;
      const { auth, db } = await import('/app/src/firebase.ts');
      if (!auth.emulatorConfig) throw new Error('Local emulators required');
      const { signInWithCredential, GoogleAuthProvider } = await import(deps.auth), { doc, setDoc, Bytes, serverTimestamp } = await import(deps.firestore);
      const user = (await (await import('/app/tests/verifiedDevice.mjs')).asVerifiedDevice(auth, signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: crypto.randomUUID(), email: `${crypto.randomUUID()}@example.test`, email_verified: true }))))).user;
      await setDoc(doc(db, 'users', user.uid), { displayName: index ? 'Navigation receiver' : 'Navigation sender', inviteCode: 'SYNTHETIC' });
      await setDoc(doc(db, 'users', user.uid, 'public', 'photo'), { bytes: Bytes.fromBase64String('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aG1cAAAAASUVORK5CYII='), updatedAt: serverTimestamp() });
      localStorage.setItem(`rinowa-setup-step:${user.uid}`, 'done');
      const { WebCrypto } = await import('/app/src/crypto.ts');
      window.engine = await WebCrypto.open(user.uid); await window.engine.ensureTrusted(); await window.engine.pump();
      return user.uid;
    }, { index, deps }));
  }
  const room = `navigation-${Date.now()}`, start = Date.now() - 120000;
  await seedRoom(room, { members: ids, last: ids[0] });
  async function send(id, at, body = `Navigation message ${id}`) {
    const ciphertext = await sender.evaluate(({ room, ids, body }) => window.engine.encrypt(room, ids, JSON.stringify({ t: 'text', b: body })), { room, ids, body });
    await seedMessage(room, id, { sender: ids[0], ciphertext, at });
  }
  for (let i = 0; i < 45; i++) await send(String(i).padStart(2, '0'), start + i * 1000);
  await receiver.evaluate(async ({ room, through }) => {
    const { auth, db } = await import('/app/src/firebase.ts'), { doc, setDoc, Timestamp } = await import(window.deps.firestore);
    await setDoc(doc(db, 'conversations', room, 'reads', auth.currentUser.uid), { lastReadAt: Timestamp.fromMillis(through) });
    await window.engine.receive(); window.engine.close();
  }, { room, through: start + 30 * 1000 });
  // JavaScript の前も、鍵の保存先を開くのが遅れている間も、同じアイコンが見える。
  assert.equal(await receiver.locator('.startup-splash img').getAttribute('src'), '/app/rinowa-icon-192-v2.png');
  await receiver.evaluate(async source => {
    const { WebCrypto } = await import(source);
    const original = WebCrypto.open;
    WebCrypto.open = async function (...args) {
      await new Promise(resolve => setTimeout(resolve, 1200));
      return original.apply(this, args);
    };
    window.startupTexts = [];
    const root = document.getElementById('root');
    window.startupObserver = new MutationObserver(() => window.startupTexts.push(root.textContent));
    window.startupObserver.observe(root, { subtree: true, childList: true, characterData: true });
  }, await appModule('crypto'));
  await receiver.unroute('**/src/main.tsx');
  await receiver.evaluate(async () => { await import(`/app/src/main.tsx?fixture=${Date.now()}`); });
  await receiver.locator('.startup-splash').waitFor();
  assert.equal(await receiver.locator('.startup-splash').textContent(), '');
  await receiver.locator('.chat-item').filter({ hasText: 'Navigation sender' }).waitFor();
  assert.equal(await receiver.locator('.startup-splash').count(), 0);
  assert.equal(await receiver.evaluate(() => window.startupTexts.some(text => /Rinowaを開いています/.test(text))), false);
  await receiver.evaluate(() => window.startupObserver.disconnect());
  console.log('PASS startup retains the original icon through delayed key preparation and transitions directly to the populated chat list.');
  await receiver.locator('.chat-item').filter({ hasText: 'Navigation sender' }).click();
  await receiver.getByRole('main').getByText('Navigation message 44', { exact: true }).waitFor();
  await receiver.locator('.unread-divider').waitFor();
  assert.equal(await receiver.locator('.unread-divider').count(), 1);
  await receiver.waitForFunction(() => document.querySelector('.unread-divider')?.nextElementSibling?.textContent.includes('Navigation message 31'));
  await receiver.waitForFunction(() => {
    const el = document.querySelector('.messages'); return el.scrollHeight - el.scrollTop - el.clientHeight < 3;
  });
  assert.equal(await receiver.getByRole('button', { name: '最新のメッセージへ' }).count(), 0);
  // 古い行が上に足されるとスクロールの位置がずれるので、全部並んでから動かす。
  await receiver.getByRole('main').getByText('Navigation message 00', { exact: true }).waitFor({ state: 'attached' });
  await receiver.locator('.messages').hover();
  // ゆっくりさかのぼっている途中で画面が描き直されても、下へ引き戻さない。
  const bottom = await receiver.locator('.messages').evaluate(el => el.scrollTop);
  for (let i = 0; i < 6; i++) {
    await receiver.mouse.wheel(0, -20);
    await receiver.waitForTimeout(60);
    await receiver.locator('.messages').evaluate(el => { const node = document.createComment('redraw'); el.append(node); node.remove(); });
    await receiver.waitForTimeout(60);
  }
  const moved = bottom - await receiver.locator('.messages').evaluate(el => el.scrollTop);
  assert.ok(moved > 100, `scrolling up slowly was pulled back to the bottom (moved ${moved}px)`);
  await receiver.mouse.wheel(0, -10000);
  await receiver.waitForFunction(() => document.querySelector('.messages').scrollTop < 3);
  await receiver.getByRole('button', { name: '最新のメッセージへ' }).waitFor();
  const oldTop = await receiver.locator('.messages').evaluate(el => el.scrollTop);
  await send('45', Date.now());
  await receiver.getByRole('main').getByText('Navigation message 45', { exact: true }).waitFor();
  assert.ok(Math.abs(await receiver.locator('.messages').evaluate(el => el.scrollTop) - oldTop) < 2, 'Incoming messages preserve the history position');
  assert.equal(await receiver.locator('.unread-divider').count(), 1, 'Marking read does not move or remove the entry boundary');
  await receiver.getByRole('button', { name: '最新のメッセージへ' }).click();
  await receiver.waitForFunction(() => { const el = document.querySelector('.messages'); return el.scrollHeight - el.scrollTop - el.clientHeight < 3; });
  assert.equal(await receiver.getByRole('button', { name: '最新のメッセージへ' }).count(), 0);
  // 続けて届いても、大きな吹き出しが復号されても、いちばん下に付いていく。
  for (let i = 46; i < 51; i++) await send(String(i), Date.now());
  const longBody = 'A long synthetic incoming bubble. '.repeat(100);
  await send('51', Date.now(), longBody);
  await receiver.getByRole('main').getByText(longBody, { exact: true }).waitFor();
  await receiver.waitForFunction(() => { const el = document.querySelector('.messages'); return el.scrollHeight - el.scrollTop - el.clientHeight < 3; });
  assert.equal(await receiver.getByRole('button', { name: '最新のメッセージへ' }).count(), 0);
  await receiver.waitForFunction(async ({ room, uid }) => {
    const { db } = await import('/app/src/firebase.ts'), { doc, getDoc } = await import(window.deps.firestore);
    const read = await getDoc(doc(db, 'conversations', room, 'reads', uid));
    const latest = await getDoc(doc(db, 'conversations', room, 'messages', '51'));
    return read.data()?.lastReadAt?.toMillis() >= latest.data()?.sentAt?.toMillis();
  }, { room, uid: ids[1] });
  // 裏で履歴を更新しても、最初の未読の境目は保つ。
  await receiver.evaluate(() => { window.dispatchEvent(new Event('rinowa-history-synced')); });
  assert.equal(await receiver.locator('.unread-divider').count(), 1);
  await receiver.getByRole('button', { name: '戻る', exact: true }).click();
  await receiver.locator('.chat-item').filter({ hasText: 'Navigation sender' }).click();
  await receiver.getByRole('main').getByText('Navigation message 45', { exact: true }).waitFor();
  await receiver.locator('.unread-divider').waitFor({ state: 'hidden' });
  await receiver.waitForFunction(() => !document.querySelector('.unread-divider'));
  assert.equal(await receiver.locator('.unread-divider').count(), 0, 'A later visit with no unread messages has no divider');
  await receiver.getByRole('button', { name: '戻る', exact: true }).click();
  // 報告どおりの手順: ホーム→設定→バージョン→確認→アプリ内で2回戻る。
  await receiver.route('**/release.php*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ version, revision: '0123456789abcdef0123', publishedAt: Date.now() }) }));
  for (let repeat = 0; repeat < 3; repeat++) {
    await receiver.getByRole('button', { name: 'アカウント', exact: true }).click();
    await receiver.getByRole('heading', { name: 'アカウント', exact: true }).waitFor();
    await receiver.getByRole('button', { name: 'バージョン' }).click();
    await receiver.getByRole('heading', { name: 'バージョン', exact: true }).waitFor();
    await receiver.getByRole('button', { name: 'アップデートを確認', exact: true }).click();
    await receiver.getByRole('button', { name: '← 戻る', exact: true }).waitFor({ state: 'visible' });
    await receiver.waitForFunction(() => !document.querySelector('.version-settings .back').disabled);
    await receiver.locator('.version-settings .back').click();
    await receiver.getByRole('heading', { name: 'アカウント', exact: true }).waitFor();
    await receiver.getByRole('button', { name: '戻る', exact: true }).click();
    await receiver.locator('.chat-item').filter({ hasText: 'Navigation sender' }).waitFor();
    assert.equal(await receiver.getByRole('heading', { name: 'バージョン', exact: true }).count(), 0);
    assert.equal(await receiver.evaluate(() => history.state.rinowaNavigation.depth), 0);
  }
  // ブラウザの戻る・進むも、同じ画面の履歴を使う。
  await receiver.getByRole('button', { name: 'アカウント', exact: true }).click();
  await receiver.getByRole('button', { name: 'バージョン' }).click();
  await receiver.evaluate(() => history.back());
  await receiver.getByRole('heading', { name: 'アカウント', exact: true }).waitFor();
  await receiver.evaluate(() => history.forward());
  await receiver.getByRole('heading', { name: 'バージョン', exact: true }).waitFor();
  await receiver.locator('.version-settings .back').click();
  await receiver.getByRole('button', { name: '戻る', exact: true }).click();
  // それまでの履歴なしで下の画面を開いても、戻ると親の画面に行く。
  await receiver.getByRole('button', { name: 'アカウント', exact: true }).click();
  await receiver.getByRole('button', { name: 'バージョン' }).click();
  await receiver.evaluate(() => history.replaceState({ ...history.state, rinowaNavigation: { ...history.state.rinowaNavigation, depth: 0 } }, ''));
  await receiver.locator('.version-settings .back').click();
  await receiver.getByRole('heading', { name: 'アカウント', exact: true }).waitFor();
  await receiver.getByRole('button', { name: '戻る', exact: true }).click();
  await receiver.locator('.chat-item').filter({ hasText: 'Navigation sender' }).click();
  await receiver.getByRole('main').getByText(longBody, { exact: true }).waitFor();
  for (const theme of ['light', 'dark']) {
    await receiver.evaluate(async theme => { const { setTheme } = await import('/app/src/theme.ts'); setTheme(theme); }, theme);
    for (const width of [320, 390, 820, 1440, 2560]) {
      await receiver.setViewportSize({ width, height: 900 });
      assert.equal(await receiver.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const composer = await receiver.locator('.composer').boundingBox();
      assert.ok(composer.y + composer.height <= 901, 'Composer remains in the viewport');
    }
  }
  await receiver.setViewportSize({ width: 390, height: 844 });
  await receiver.evaluate(async () => { const { setTheme } = await import('/app/src/theme.ts'); setTheme('light'); });
  await receiver.screenshot({ path: new URL('navigation-chat-light.png', output).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
  assert.deepEqual(errors, []);
  console.log('PASS in-app settings/version/check back navigation and browser back/forward, incoming bottom following after rapid and large decrypted messages, unread boundary before receipt updates, history scroll preservation on incoming messages, jump to latest, reopening without unread, and light/dark layouts at 320–2560px.');
  await receiver.locator('.conversation-head .profile-photo').waitFor();
  await receiver.route('**/src/main.tsx', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
  await receiver.reload();
  await receiver.evaluate(async deps => {
    const { auth, db } = await import('/app/src/firebase.ts');
    await auth.authStateReady();
    const { disableNetwork } = await import(deps.firestore);
    await disableNetwork(db);
  }, deps);
  await receiver.unroute('**/src/main.tsx');
  await receiver.evaluate(async () => { await import(`/app/src/main.tsx?offlineFixture=${Date.now()}`); });
  await receiver.locator('.chat-item').filter({ hasText: 'Navigation sender' }).waitFor({ state: 'attached' });
  await receiver.locator('.conversation-head .profile-photo').waitFor();
  await receiver.getByRole('main').getByText(longBody, { exact: true }).waitFor();
  assert.equal(await receiver.locator('.pending-message').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS cold start with Firestore network disabled renders saved peer names, avatar and readable chat history without loading placeholders.');
} finally { await browser.close(); }
