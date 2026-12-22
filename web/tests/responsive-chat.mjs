import { testOutputURL } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir, copyFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';

const base = 'http://127.0.0.1:5173/app/';
const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
const output = testOutputURL(import.meta.url);
await mkdir(output, { recursive: true });
const clip = new URL('synthetic-video.mp4', output).pathname.replace(/^\/([A-Za-z]:)/, '$1');
if (process.env.TEST_VIDEO) await copyFile(process.env.TEST_VIDEO, clip);
else execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=24', '-t', '0.5', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', clip]);
const firebase = await (await fetch(`${base}src/firebase.ts`)).text();
const deps = Object.fromEntries(['auth', 'firestore'].map(name => [name, firebase.match(new RegExp(`"([^"\\n]*firebase_${name}\\.js[^"\\n]*)"`))[1]]));
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const errors = [], media = new Map(), fetched = [];
try {
  const pages = [await browser.newPage(), await browser.newPage({ viewport: { width: 390, height: 844 } })];
  const ids = [];
  for (const [index, page] of pages.entries()) {
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/src/main.tsx', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
    await page.route('**/media.php?*', async route => { const id = new URL(route.request().url()).searchParams.get('id'); media.set(id, Buffer.concat([media.get(id) || Buffer.alloc(0), route.request().postDataBuffer()])); await route.fulfill({ json: { ok: true } }); });
    await page.route('**/media_get.php?*', route => { const id = new URL(route.request().url()).searchParams.get('id'); fetched.push(id); return route.fulfill({ contentType: 'application/octet-stream', body: media.get(id) }); });
    await page.goto(base);
    ids.push(await page.evaluate(async ({ index, deps }) => {
      window.deps = deps;
      const { auth, db } = await import('/app/src/firebase.ts');
      if (!auth.emulatorConfig) throw new Error('Use local emulators only');
      const { signInWithCredential, GoogleAuthProvider } = await import(deps.auth), { doc, setDoc, Bytes } = await import(deps.firestore);
      const { WebCrypto } = await import('/app/src/crypto.ts');
      const user = (await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: crypto.randomUUID(), email: `${crypto.randomUUID()}@example.test`, email_verified: true })))).user;
      await setDoc(doc(db, 'users', user.uid), { displayName: index ? 'Sample receiver' : 'Sample sender', statusMessage: 'Synthetic profile', inviteCode: 'SYNTHETIC' });
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = index ? '#ce773b' : '#37795f'; ctx.fillRect(0, 0, 64, 64); ctx.fillStyle = 'white'; ctx.fillRect(18, 18, 28, 28);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg'));
      await setDoc(doc(db, 'users', user.uid, 'public', 'photo'), { bytes: Bytes.fromUint8Array(new Uint8Array(await blob.arrayBuffer())) });
      localStorage.setItem(`rinowa-setup-step:${user.uid}`, 'done'); localStorage.setItem('rinowa-theme', 'dark');
      window.engine = await WebCrypto.open(user.uid); await window.engine.ensureTrusted(); await window.engine.pump(); return user.uid;
    }, { index, deps }));
  }
  const [sender, page] = pages, room = `responsive-${Date.now()}`, group = `${room}-group`;
  await sender.evaluate(async ({ ids, room, group }) => {
    const { db } = await import('/app/src/firebase.ts'), { doc, setDoc, Timestamp } = await import(window.deps.firestore);
    for (const id of [room, group]) await setDoc(doc(db, 'conversations', id), { type: id === room ? 'direct' : 'group', title: id === room ? '' : 'Sample group', memberIds: ids, acceptedBy: [ids[0]], lastMessageAt: Timestamp.now() });
  }, { ids, room, group });
  await page.evaluate(async ({ uid, room, group }) => {
    const { db } = await import('/app/src/firebase.ts'), { doc, updateDoc, arrayUnion } = await import(window.deps.firestore);
    for (const id of [room, group]) await updateDoc(doc(db, 'conversations', id), { acceptedBy: arrayUnion(uid) });
  }, { uid: ids[1], room, group });
  const attachments = await sender.evaluate(async ({ video, room }) => {
    const { uploadMedia, base64 } = await import('/app/src/media.ts');
    const canvas = document.createElement('canvas'); canvas.width = 480; canvas.height = 640;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 480, 640); ctx.fillStyle = '#2c8173'; ctx.fillRect(60, 100, 360, 440);
    const photo = new Uint8Array(await (await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg'))).arrayBuffer());
    const still = document.createElement('canvas'); still.width = 180; still.height = 320;
    const draw = still.getContext('2d'); draw.fillStyle = '#3b7fb2'; draw.fillRect(0, 0, 180, 320); draw.fillStyle = '#dfb454'; draw.fillRect(20, 30, 140, 260);
    const thumb = new Uint8Array(await (await new Promise(resolve => still.toBlob(resolve, 'image/jpeg'))).arrayBuffer());
    return { photo: { t: 'image', ...await uploadMedia(photo, 'perm', undefined, undefined, room), w: 480, h: 640, th: base64(photo) }, video: { t: 'video', ...await uploadMedia(Uint8Array.from(atob(video), c => c.charCodeAt(0)), 'perm', undefined, undefined, room), w: 720, h: 1280, ms: 500, th: base64(thumb) } };
  }, { video: (await readFile(clip)).toString('base64'), room });
  const start = Date.now() - 60000;
  async function message(from, id, content, at) {
    await from.evaluate(async ({ room, ids, id, content, at }) => {
      const { auth, db } = await import('/app/src/firebase.ts'), { doc, setDoc, Timestamp } = await import(window.deps.firestore);
      const ciphertext = await window.engine.encrypt(room, ids, JSON.stringify(content));
      await setDoc(doc(db, 'conversations', room, 'messages', id), { senderId: auth.currentUser.uid, kind: 'enc', ciphertext, sentAt: Timestamp.fromMillis(at), reactions: {} });
    }, { room, ids, id, content, at });
  }
  await message(sender, 'text-0', { t: 'text', b: 'Sample incoming' }, start);
  await message(sender, 'text-1', { t: 'text', b: 'Sample consecutive' }, start + 100);
  await page.evaluate(async () => { await window.engine.receive(); });
  await message(page, 'text-2', { t: 'text', b: 'Sample reply', r: { id: 'text-0', name: 'Sample sender', excerpt: 'Sample incoming' } }, start + 200);
  await message(sender, 'photo', attachments.photo, start + 300);
  await message(sender, 'video', attachments.video, start + 400);
  await message(page, 'landscape', { ...attachments.video, w: 1280, h: 720 }, start + 500);
  await message(sender, 'unknown', { ...attachments.video, w: undefined, h: undefined }, start + 600);
  await page.evaluate(async () => { await window.engine.receive(); window.engine.close(); });
  await page.unroute('**/src/main.tsx'); await page.evaluate(async () => { await import(`/app/src/main.tsx?fixture=${Date.now()}`); });
  await page.locator('.chat-item').filter({ hasText: 'Sample sender' }).waitFor();
  await page.getByRole('button', { name: '会話を検索', exact: true }).click(); await page.getByPlaceholder('会話を検索').fill('group');
  await page.locator('.chat-item').filter({ hasText: 'Sample group' }).waitFor(); assert.equal(await page.locator('.chat-item').count(), 1);
  await page.getByRole('button', { name: '会話を検索', exact: true }).click(); assert.equal(await page.getByPlaceholder('会話を検索').isVisible(), false);
  await page.locator('.chat-item').filter({ hasText: 'Sample sender' }).waitFor();
  await page.screenshot({ path: new URL('mobile-home.png', output).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
  await page.locator('.chat-item').filter({ hasText: 'Sample sender' }).click();
  await page.getByText('Sample consecutive', { exact: true }).waitFor();
  await page.locator('.video-poster').nth(2).waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('.message-avatar-slot img')].every(img => img.complete && img.naturalWidth));
  const rows = page.locator('.message-row');
  assert.equal(await rows.nth(0).locator('.message-avatar-slot img').count(), 1);
  assert.equal(await rows.nth(1).locator('.message-avatar-slot img').count(), 0);
  assert.equal(await rows.nth(1).locator('.message-avatar-slot').count(), 1);
  assert.equal(await rows.nth(2).locator('.message-avatar-slot').count(), 0);
  assert.equal(await page.locator('.sender-name').count(), 0, 'Direct chat does not repeat the sender name');
  const previousPhoto = await page.locator('.conversation-head .profile-photo').getAttribute('src');
  await sender.evaluate(async () => {
    const { auth, db } = await import('/app/src/firebase.ts'), { doc, setDoc, Bytes } = await import(window.deps.firestore);
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 64;
    const draw = canvas.getContext('2d'); draw.fillStyle = '#37795f'; draw.fillRect(0, 0, 64, 64); draw.fillStyle = '#f4cc69'; draw.fillRect(18, 18, 28, 28);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg'));
    await setDoc(doc(db, 'users', auth.currentUser.uid, 'public', 'photo'), { bytes: Bytes.fromUint8Array(new Uint8Array(await blob.arrayBuffer())) });
  });
  await page.waitForFunction(previous => [...document.querySelectorAll('.conversation-head .profile-photo,.message-avatar-slot .profile-photo')].every(img => img.src !== previous && img.complete && img.naturalWidth), previousPhoto);
  assert.equal(await page.locator('.conversation-head .profile-photo,.message-avatar-slot .profile-photo').evaluateAll(images => new Set(images.map(img => img.src)).size), 1, 'Header and message avatars share one live image');
  assert.equal(fetched.includes(attachments.video.id), false, 'Poster display must not download the encrypted video');
  for (const width of [320, 390, 700, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const sizes = await page.locator('.video-poster').evaluateAll(elements => elements.map(el => ({ w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height })));
    for (const size of sizes) assert.ok(size.w > 140 && size.h > 85, `Video poster is usable at ${width}px`);
    assert.ok(Math.abs(sizes[0].w / sizes[0].h - 720 / 1280) < .02, 'Portrait ratio is preserved');
    assert.ok(Math.abs(sizes[1].w / sizes[1].h - 1280 / 720) < .02, 'Landscape ratio is preserved');
    assert.ok(Math.abs(sizes[2].w / sizes[2].h - 720 / 1280) < .02, 'Older messages infer their ratio from the thumbnail');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.locator('.sidebar').isVisible(), width > 700);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await rows.nth(0).scrollIntoViewIfNeeded();
  await page.screenshot({ path: new URL('mobile-chat.png', output).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
  await page.locator('.message-avatar-slot button').first().click(); await page.getByRole('dialog', { name: 'プロフィール' }).waitFor();
  await page.getByRole('button', { name: 'プロフィールを閉じる' }).click();
  await page.locator('.conversation-head .avatar-button').click(); await page.getByRole('dialog', { name: 'プロフィール' }).waitFor(); await page.getByRole('button', { name: 'プロフィールを閉じる' }).click();
  await page.getByRole('button', { name: '写真を開く', exact: true }).click();
  const viewer = page.getByRole('dialog', { name: '写真', exact: true }); await viewer.waitFor();
  const bounds = await viewer.boundingBox(); assert.ok(Math.abs(bounds.width - 390) < 1 && Math.abs(bounds.height - 844) < 1 && bounds.x === 0 && bounds.y === 0);
  await page.screenshot({ path: new URL('mobile-photo-viewer.png', output).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
  await page.getByRole('button', { name: '操作ボタンの表示を切り替える' }).click(); assert.equal(await page.getByRole('button', { name: '写真を保存' }).isVisible(), false);
  await page.getByRole('button', { name: '操作ボタンの表示を切り替える' }).click(); await page.getByRole('button', { name: '写真を閉じる' }).click();
  await page.locator('.video-poster').first().click(); await page.waitForFunction(() => document.querySelector('.photo-viewer video')?.videoWidth === 720);
  assert.equal(await page.locator('.media-content > video').count(), 0, 'Video opens in the viewer instead of replacing the chat poster');
  const download = page.waitForEvent('download'); await page.getByRole('button', { name: '動画を保存', exact: true }).click();
  assert.deepEqual(await readFile(await (await download).path()), await readFile(clip));
  await page.getByRole('button', { name: '動画を閉じる' }).click();
  await page.setViewportSize({ width: 1440, height: 900 }); await rows.nth(3).scrollIntoViewIfNeeded();
  await page.screenshot({ path: new URL('desktop-chat.png', output).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(async () => { const { setTheme } = await import('/app/src/theme.ts'); setTheme('light'); });
  await rows.nth(0).scrollIntoViewIfNeeded();
  await page.screenshot({ path: new URL('mobile-chat-light.png', output).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
  await page.getByRole('button', { name: '戻る', exact: true }).click();
  await page.locator('.chat-item').filter({ hasText: 'Sample sender' }).waitFor();
  await page.screenshot({ path: new URL('mobile-home-light.png', output).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
  assert.deepEqual(errors, []);
  console.log('PASS real chat/home at 320–1440px, grouped sender icons and profiles, portrait/landscape/legacy posters, lazy encrypted video, fullscreen photo toggle and exact video download.');
} finally { await browser.close(); }
