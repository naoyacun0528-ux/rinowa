import { testOutputURL } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
const base = 'http://127.0.0.1:5173/rinowa/app/';
const output = testOutputURL(import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
async function fixture(context) {
  const page = await context.newPage();
  await page.route('**/src/main.tsx', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto(base);
  return page;
}
try {
  const context = await browser.newContext(), page = await fixture(context);
  const names = await page.evaluate(async () => {
    const { WebCrypto } = await import('/rinowa/app/src/crypto.ts');
    const engine = await WebCrypto.open('synthetic-erased');
    await engine.close();
    const names = (await indexedDB.databases()).map(db => db.name).filter(name => name.startsWith('rinowa-web-crypto-synthetic-erased'));
    const { saveThread } = await import('/rinowa/app/src/threadCache.ts');
    const { saveArchive } = await import('/rinowa/app/src/localArchive.ts');
    const { updateOutbox } = await import('/rinowa/app/src/outbox.ts');
    const { saveBackupSettings } = await import('/rinowa/app/src/automaticBackup.ts');
    const { setPushPreferences } = await import('/rinowa/app/src/pushStorage.ts');
    for (const owner of ['synthetic-erased', 'synthetic-kept']) {
      await saveThread(owner, 'room', [{ id: 'message', senderId: owner, kind: 'text', text: 'Synthetic fixture', sentAt: 1 }]);
      await saveArchive(owner, [{ c: 'room', m: 'message', s: owner, t: 1, e: '{"t":"text","b":"Synthetic fixture"}' }]);
      await updateOutbox(owner, () => [{ id: 'pending', owner, conversation: 'room', members: [owner], content: { t: 'text', b: 'Synthetic fixture' }, sentAt: 1, delivery: 'sending' }]);
      await saveBackupSettings(owner, { password: 'Synthetic-123', enabled: true, lastSaved: 1 });
      await setPushPreferences(owner, true, true);
      localStorage.setItem(`rinowa-web-mailbox:${owner}:device`, '[]'); localStorage.setItem(`rinowa-setup-step:${owner}`, 'done');
      localStorage.setItem('rinowa-viewed:' + JSON.stringify([owner, 'room']), '["message"]');
    }
    return names;
  });
  assert.ok(names.length >= 1, 'Real SDK created persistent stores');
  const other = await fixture(context);
  await other.evaluate(async () => { const { saveThread } = await import('/rinowa/app/src/threadCache.ts'); window.saveLate = () => saveThread('synthetic-erased', 'late', [{ id: 'late', kind: 'text', text: 'Synthetic late write', senderId: 'synthetic-erased', sentAt: 2 }]); });
  await page.evaluate(async () => { const storage = await import('/rinowa/app/src/accountStorage.ts'); await storage.retireAccount('synthetic-erased'); await storage.eraseAccountStorage('synthetic-erased'); });
  await other.waitForTimeout(100);
  assert.equal(await other.evaluate(async () => { try { await window.saveLate(); return false; } catch { return true; } }), true, 'Another tab cannot resurrect retired records');
  const erased = await page.evaluate(async () => {
    const { loadThread } = await import('/rinowa/app/src/threadCache.ts'); const { loadArchive } = await import('/rinowa/app/src/localArchive.ts');
    const { loadOutbox } = await import('/rinowa/app/src/outbox.ts'); const { backupSettings } = await import('/rinowa/app/src/automaticBackup.ts'); const { pushSettings } = await import('/rinowa/app/src/pushStorage.ts');
    return { thread: await loadThread('synthetic-erased', 'room').catch(() => []), archive: await loadArchive('synthetic-erased'), outbox: await loadOutbox('synthetic-erased'), backup: await backupSettings('synthetic-erased'), push: await pushSettings('synthetic-erased'), kept: (await loadThread('synthetic-kept', 'room')).length, names: (await indexedDB.databases()).map(db => db.name), keys: Object.keys(localStorage) };
  });
  for (const value of [erased.thread, erased.archive, erased.outbox]) assert.deepEqual(value, []);
  assert.equal(erased.backup, null); assert.equal(erased.push, null); assert.equal(erased.kept, 1);
  for (const name of names) assert.ok(!erased.names.includes(name), `SDK store erased: ${name}`);
  assert.ok(!erased.keys.some(key => key.includes('synthetic-erased')));
  console.log('PASS real crypto stores and owner data erased; unrelated owner preserved; other-tab late writes blocked');
  const refs = await page.evaluate(async () => {
    const { ownedMediaReferences } = await import('/rinowa/app/src/mediaBinding.ts');
    const id = 'a'.repeat(64), oid = 'b'.repeat(64), content = { t: 'image', id, k: 'synthetic-key', oid, ok: 'synthetic-original-key' };
    return ownedMediaReferences([{ senderId: 'owner', content }, { senderId: 'owner', content }, { senderId: 'recipient', content }, { senderId: 'owner', retracted: true, content: { ...content, id: 'c'.repeat(64) } }, { senderId: 'owner', content: { t: 'video', id: 'd'.repeat(64) } }], 'owner');
  });
  assert.deepEqual(refs, [{ id: 'a'.repeat(64), class: 'perm' }, { id: 'b'.repeat(64), class: 'orig' }]);
  const resume = await page.evaluate(async () => {
    localStorage.removeItem('rinowa-retired-owners'); localStorage.setItem('rinowa-erasure-pending', '["synthetic-resume"]');
    const storage = await import('/rinowa/app/src/accountStorage.ts'); await storage.resumeAccountErasure();
    return { pending: localStorage.getItem('rinowa-erasure-pending'), markers: JSON.parse(localStorage.getItem('rinowa-retired-owners')) };
  });
  assert.equal(resume.pending, null); assert.equal(resume.markers.length, 1);
  console.log('PASS owned media extraction excludes recipients/unkeyed/retracted rows; interrupted retirement resumes with permanent write barrier');
  await context.close();

  const styles = await browser.newContext(), view = await fixture(styles);
  await view.addStyleTag({ url: base + 'src/style.css' });
  await view.evaluate(() => { document.getElementById('root').innerHTML = '<div class="app-shell"><aside class="sidebar"></aside><main class="main-panel"><section class="detail-page"><h1>設定</h1><p>説明の文字</p><button class="primary">操作</button><div class="message-row own"><div class="bubble">送信したメッセージ</div></div></section></main></div>'; });
  const proof = [];
  for (const width of [390, 700, 701, 760, 761, 2560]) for (const theme of ['light', 'dark']) {
    await view.setViewportSize({ width, height: 900 });
    await view.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const values = await view.evaluate(() => {
      function contrast(fg, bg) { const rgb = color => color.match(/[\d.]+/g).slice(0, 3).map(Number); const l = color => rgb(color).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0); return (Math.max(l(fg), l(bg)) + .05) / (Math.min(l(fg), l(bg)) + .05); }
      const style = selector => getComputedStyle(document.querySelector(selector)); const button = style('.primary'), bubble = style('.bubble');
      return { width: document.querySelector('.detail-page').getBoundingClientRect().width, overflow: document.documentElement.scrollWidth > innerWidth, primary: contrast(button.color, button.backgroundColor), outgoing: contrast(bubble.color, bubble.backgroundColor), secondary: contrast(style('.detail-page p').color, style('.main-panel').backgroundColor) };
    });
    assert.equal(values.overflow, false); if (width === 2560) assert.ok(values.width <= 840);
    for (const name of ['primary', 'outgoing', 'secondary']) assert.ok(values[name] >= 4.5, `${theme} ${name}: ${values[name]}`);
    proof.push({ viewport: width, theme, ...values });
  }
  await view.screenshot({ path: new URL('settings-2560.png', output).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
  await writeFile(new URL('contrast-and-layout.json', output), JSON.stringify(proof, null, 2));
  console.log('PASS settings width, no horizontal overflow, light/dark text and button contrast at mobile/breakpoint/2560px sizes');
  await styles.close();

  const pages = await browser.newContext(), list = await fixture(pages);
  const owner = await list.evaluate(async () => {
    const source = await (await fetch('/rinowa/app/src/firebase.ts')).text(); const authPath = source.match(/"([^"\n]*firebase_auth\.js[^"\n]*)"/)[1]; const sdk = await import(authPath); const { auth } = await import('/rinowa/app/src/firebase.ts');
    if (!auth.emulatorConfig) throw new Error('Local auth emulator required');
    return (await sdk.signInWithCredential(auth, sdk.GoogleAuthProvider.credential(JSON.stringify({ sub: `pagination-${Date.now()}`, email: `pagination-${Date.now()}@example.test`, email_verified: true })))).user.uid;
  });
  const seed = async (ids) => {
    const writes = ids.map(i => ({ update: { name: `projects/echo-cfe37/databases/(default)/documents/conversations/synthetic-page-${owner}-${i}`, fields: { type: { stringValue: 'direct' }, memberIds: { arrayValue: { values: [{ stringValue: owner }, { stringValue: 'synthetic-peer' }] } }, acceptedBy: { arrayValue: { values: [{ stringValue: owner }] } }, lastMessageAt: { timestampValue: new Date(1700000000000 + i * 1000).toISOString() } } } }));
    const response = await fetch('http://127.0.0.1:8080/v1/projects/echo-cfe37/databases/(default)/documents:batchWrite', { method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ writes }) });
    assert.ok(response.ok); const value = await response.json(); assert.ok(value.status.every(status => !status.code));
  };
  await seed(Array.from({ length: 205 }, (_, i) => i));
  await list.evaluate(async owner => {
    const source = await (await fetch('/rinowa/app/src/firebase.ts')).text(); const path = source.match(/"([^"\n]*firebase_firestore\.js[^"\n]*)"/)[1]; const fs = await import(path); const { db } = await import('/rinowa/app/src/firebase.ts'); const { observeCursorPages } = await import('/rinowa/app/src/cursorPages.ts');
    window.pager = observeCursorPages(fs.query(fs.collection(db, 'conversations'), fs.where('memberIds', 'array-contains', owner)), 'lastMessageAt', rows => { window.ids = rows.map(row => row.id); }, state => { window.pageState = state; }, error => { window.failure = error.message; });
  }, owner);
  await list.waitForFunction(() => window.ids?.length === 200, null, { timeout: 20000 });
  await list.evaluate(() => window.pager.more()); await list.waitForFunction(() => window.ids?.length === 205);
  await seed([205]); await list.waitForFunction(() => window.ids?.length === 206);
  const ids = await list.evaluate(() => window.ids); assert.equal(new Set(ids).size, 206); assert.ok(ids.some(id => id.endsWith('-0'))); assert.ok(ids[0].endsWith('-205'));
  console.log('PASS 205 conversations via cursor pages, live new-head boundary migration, no duplicate or lost oldest row');
  await pages.close();
} finally { await browser.close(); }
