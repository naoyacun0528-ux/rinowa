import { testOutput, videoFixture } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import { verifyRegistration, dismissSetup } from './registration-helper.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { readFile, mkdir } from 'node:fs/promises';

const base = process.env.TEST_URL || 'http://127.0.0.1:5173/rinowa/app/';
if (!new URL(base).hostname.match(/^(127\.0\.0\.1|localhost)$/)) {
  throw new Error('This test creates accounts and must only use local emulators.');
}
const browser = await chromium.launch({
  executablePath: browserExecutable(),
  headless: true,
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});
const failures = [];
const pages = [];
try {
  const contexts = await Promise.all([browser.newContext({ permissions: ['microphone', 'camera'] }), browser.newContext({ permissions: ['microphone', 'camera'] })]);
  const [a, b] = await Promise.all(contexts.map(context => context.newPage()));
  pages.push(a, b);
  for (const [label, page] of [['A', a], ['B', b]]) {
    page.on('pageerror', error => failures.push(`${label}: ${error.message}`));
  }
  async function register(page, label) {
    await page.goto(base);
    await page.getByText('新しくアカウントを作る').click();
    const email = `rinowa-${label}-${Date.now()}@example.test`;
    await page.getByLabel('メールアドレス').fill(email);
    await page.getByLabel('パスワード', { exact: true }).fill('LocalTest123!');
    await page.getByLabel('パスワード（確認）').fill('LocalTest123!');
    await page.getByRole('button', { name: '確認メールを送って登録する', exact: true }).click();
    await verifyRegistration(page, email, base);
    await page.getByText('メッセージ', { exact: true }).waitFor({ timeout: 30000 });
  }
  await register(a, 'a');
  await register(b, 'b');
  await b.getByRole('button', { name: 'アカウント', exact: true }).click();
  await b.waitForFunction(() => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(document.querySelector('.info-card strong')?.textContent || ''));
  const invite = (await b.locator('.info-card strong').innerText()).replace('-', '');
  await a.getByRole('button', { name: '新しい会話', exact: true }).click();
  await a.getByPlaceholder('ABCD-EFGH').fill(invite);
  await a.getByRole('button', { name: '相手を探す', exact: true }).click();
  await a.getByPlaceholder('メッセージ', { exact: true }).waitFor({ timeout: 30000 });
  const message = `encrypted-${Date.now()}`;
  await a.getByPlaceholder('メッセージ', { exact: true }).fill(message);
  await a.getByRole('button', { name: '送信', exact: true }).click();
  await a.getByText(message, { exact: true }).waitFor({ timeout: 30000 });
  await b.getByRole('button', { name: '戻る', exact: true }).click();
  await b.locator('.chat-item').first().click();
  await b.getByText(message, { exact: true }).waitFor({ timeout: 30000 });
  console.log('PASS: encrypted message received and decrypted in a second browser.');
  await b.getByRole('button', { name: '承諾', exact: true }).click();
  await b.getByText(message, { exact: true }).click();
  await b.getByRole('button', { name: '返信', exact: true }).click();
  await b.getByPlaceholder('メッセージ', { exact: true }).fill('reply-' + message);
  await b.getByRole('button', { name: '送信', exact: true }).click();
  await a.locator('.messages').getByText('reply-' + message, { exact: true }).waitFor({ timeout: 30000 });
  await a.reload();
  await a.locator('.chat-item').first().click();
  await a.getByText(message, { exact: true }).waitFor({ timeout: 30000 });
  await a.getByText(message, { exact: true }).first().click();
  await a.getByRole('button', { name: 'リアクション', exact: true }).first().click();
  await a.locator('.reaction-picker button').nth(4).click();
  await b.getByRole('button', { name: '👍 1', exact: true }).waitFor({ timeout: 30000 });
  console.log('PASS: invitation acceptance, reply, reload persistence and reactions.');
  const media = new Map();
  for (const page of [a, b]) {
    await page.route('**/media.php?*', async route => {
      const url = new URL(route.request().url()), id = url.searchParams.get('id');
      const bytes = route.request().postDataBuffer();
      media.set(id, Buffer.concat([media.get(id) || Buffer.alloc(0), bytes]));
      await route.fulfill({ json: { stored: true, received: media.get(id).length } });
    });
    await page.route('**/media_get.php?*', async route => {
      const bytes = media.get(new URL(route.request().url()).searchParams.get('id'));
      await route.fulfill({ status: bytes ? 200 : 404, contentType: 'application/octet-stream', body: bytes || Buffer.alloc(0) });
    });
  }
  await a.locator('.attachment-button input').setInputFiles('public/stickers/st_iine.png');
  const editor = a.getByRole('dialog', { name: '写真を送信' });
  await editor.getByLabel('切り抜き', { exact: true }).selectOption('1');
  await editor.getByRole('button', { name: '回転', exact: true }).click();
  await editor.getByRole('checkbox', { name: '元の写真も送る', exact: false }).check();
  await editor.getByRole('button', { name: '送信', exact: true }).click();
  await b.locator('.messages img[alt="写真"][src^="blob:"]').waitFor({ timeout: 30000 });
  assert.equal(await b.locator('.messages img[alt="写真"]').evaluate(image => image.complete && image.naturalWidth > 0), true);
  assert.equal([...media.values()][0].includes(Buffer.from('PNG')), false, 'Server receives sealed bytes');
  await b.getByRole('button', { name: '写真を開く', exact: true }).click();
  await b.getByRole('dialog', { name: '写真', exact: true }).waitFor();
  const saved = b.waitForEvent('download');
  await b.getByRole('button', { name: '写真を保存', exact: true }).click();
  assert.ok((await readFile(await (await saved).path())).length > 0);
  await b.getByRole('button', { name: '写真を閉じる', exact: true }).click();
  const originalDownload = b.waitForEvent('download');
  await b.getByRole('button', { name: '元の写真を保存', exact: true }).click();
  assert.deepEqual(await readFile(await (await originalDownload).path()), await readFile('public/stickers/st_iine.png'));
  const fetched = [];
  b.on('request', request => { if (request.url().includes('/media_get.php')) fetched.push(request.url()); });
  const beforeVideo = fetched.length;
  await a.locator('.attachment-button input').setInputFiles(videoFixture());
  await b.getByRole('button', { name: '動画を再生', exact: true }).waitFor({ timeout: 60000 });
  assert.equal(fetched.length, beforeVideo, 'Video stays encrypted on the server until play is requested');
  await b.getByRole('button', { name: '動画を再生', exact: true }).click();
  await b.waitForFunction(() => document.querySelector('.photo-viewer video')?.videoWidth > 0);
  assert.deepEqual(await b.locator('.photo-viewer video').evaluate(video => [video.videoWidth, video.videoHeight]), [720, 1280]);
  const savedVideo = b.waitForEvent('download');
  await b.getByRole('button', { name: '動画を保存', exact: true }).click();
  assert.ok((await readFile(await (await savedVideo).path())).length > 0);
  await b.getByRole('button', { name: '動画を閉じる', exact: true }).click();
  console.log('PASS: photo crop/rotation/viewer, exact original download, encrypted 720p MOV conversion, lazy video download and save.');

  await a.getByRole('button', { name: 'スタンプ', exact: true }).click();
  await a.locator('.sticker-tabs input').setInputFiles('public/stickers/st_iine.png');
  await a.getByRole('dialog', { name: 'スタンプを作る', exact: true }).getByRole('button', { name: '作成', exact: true }).click();
  await a.getByRole('dialog', { name: 'スタンプを作る', exact: true }).waitFor({ state: 'hidden' });
  await a.waitForFunction(() => document.querySelectorAll('.sticker-grid > div').length === 9);
  await a.locator('.sticker-grid > div').last().locator('button').first().click();
  await b.locator('.messages img[alt="スタンプ"][src^="blob:"]').waitFor({ timeout: 30000 });
  const alpha = await b.locator('.messages img[alt="スタンプ"][src^="blob:"]').evaluate(async image => { await image.decode(); const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight; const context = canvas.getContext('2d'); context.drawImage(image, 0, 0); return context.getImageData(0, 0, 1, 1).data[3]; });
  assert.equal(alpha, 0, 'Edited custom sticker preserves transparency');

  await a.locator('.sticker-grid > div').first().locator('button').first().click();
  await b.locator('.messages img[alt="スタンプ"]').waitFor({ timeout: 30000 });
  await a.getByRole('button', { name: 'スタンプを閉じる', exact: true }).click();
  console.log('PASS: encrypted photo upload/download and shared built-in stickers.');
  for (const page of [a, b]) await page.route('**/ice.php', route => route.fulfill({ json: { iceServers: [] } }));
  await a.getByRole('button', { name: '音声通話', exact: true }).click();
  await b.getByRole('button', { name: '応答', exact: true }).waitFor({ timeout: 30000 });
  await b.getByRole('button', { name: '応答', exact: true }).click();
  await a.getByText('通話中', { exact: true }).waitFor({ timeout: 30000 });
  await b.getByText('通話中', { exact: true }).waitFor({ timeout: 30000 });
  await a.getByRole('button', { name: '通話を終了', exact: true }).click();
  await b.getByRole('dialog', { name: '通話', exact: true }).waitFor({ state: 'hidden', timeout: 30000 });
  console.log('PASS: encrypted WebRTC audio signaling, connection and hangup.');
  await a.getByRole('button', { name: 'ビデオ通話', exact: true }).click();
  await b.getByRole('button', { name: '応答', exact: true }).click();
  await a.getByText('通話中', { exact: true }).waitFor({ timeout: 30000 });
  await b.getByText('通話中', { exact: true }).waitFor({ timeout: 30000 });
  await b.waitForFunction(() => document.querySelector('.call-overlay video')?.videoWidth > 0);
  await a.getByRole('button', { name: 'カメラ切り替え', exact: true }).click();
  await a.waitForFunction(() => ![...document.querySelectorAll('button')].find(button => button.textContent.includes('カメラ切り替え'))?.disabled);
  await a.getByRole('button', { name: '音声に切り替え', exact: true }).click();
  await b.getByText('相手のカメラはオフです', { exact: true }).waitFor();
  await a.getByRole('button', { name: 'ビデオに切り替え', exact: true }).click();
  await b.getByText('相手のカメラはオフです', { exact: true }).waitFor({ state: 'hidden' });
  await a.getByRole('button', { name: 'ミュート', exact: true }).click();
  await a.getByRole('button', { name: 'ミュート解除', exact: true }).click();

  await a.getByRole('button', { name: '通話を終了', exact: true }).click();
  await b.getByRole('dialog', { name: '通話', exact: true }).waitFor({ state: 'hidden', timeout: 30000 });
  console.log('PASS: WebRTC video frames, camera switching, video/audio transitions, mute and hangup.');
  await b.locator('.call-notice').last().waitFor();
  assert.ok(await b.locator('.call-notice').last().evaluate(element => element.getBoundingClientRect().height >= 70));
  assert.match(await b.locator('.call-notice').last().innerText(), /通話時間/);
  await a.setViewportSize({ width: 390, height: 844 });
  await a.screenshot({ path: testOutput(import.meta.url, 'mobile-media-chat.png'), animations: 'disabled' });
  await a.setViewportSize({ width: 1280, height: 800 });
  await a.getByRole('button', { name: '新しい会話', exact: true }).click();
  await a.getByRole('button', { name: 'グループを作る', exact: true }).click();
  await a.getByLabel('グループ名').fill('Local group');
  await a.getByPlaceholder('ABCD-EFGH').fill(invite);
  await a.getByRole('button', { name: 'グループを作成', exact: true }).click();
  await a.getByPlaceholder('メッセージ', { exact: true }).fill('group-' + message);
  await a.getByRole('button', { name: '送信', exact: true }).click();
  await b.locator('.chat-item').filter({ hasText: 'Local group' }).click();
  await b.getByText('group-' + message, { exact: true }).waitFor({ timeout: 30000 });
  await b.getByRole('button', { name: '承諾', exact: true }).click();
  console.log('PASS: separate encrypted group room and invitation.');
  await mkdir(testOutput(import.meta.url), { recursive: true });
  await a.setViewportSize({ width: 390, height: 844 });
  await a.screenshot({ path: testOutput(import.meta.url, 'mobile-chat.png'), animations: 'disabled' });
  assert.equal(await a.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await a.emulateMedia({ colorScheme: 'dark' });
  await a.screenshot({ path: testOutput(import.meta.url, 'mobile-chat-dark.png'), animations: 'disabled' });
  await a.emulateMedia({ colorScheme: 'light' });
  await a.setViewportSize({ width: 1280, height: 800 });
  await a.screenshot({ path: testOutput(import.meta.url, 'desktop-chat.png'), animations: 'disabled' });
  await a.getByRole('button', { name: 'アカウント', exact: true }).click();
  await a.getByRole('button', { name: 'プロフィール', exact: false }).click();
  await a.locator('input[type=file]').setInputFiles('public/stickers/st_iine.png');
  const profileEditor = a.getByRole('dialog', { name: 'プロフィール写真', exact: true });
  await profileEditor.getByRole('button', { name: '回転', exact: true }).click();
  await profileEditor.getByRole('button', { name: '保存', exact: true }).click();
  await profileEditor.waitFor({ state: 'hidden' });
  await a.getByLabel('名前', { exact: true }).fill('Local profile');
  await a.getByRole('button', { name: '保存', exact: true }).click();
  await a.getByText('Local profile', { exact: true }).waitFor();
  await a.getByRole('button', { name: 'バックアップ', exact: false }).click();
  await a.getByLabel('バックアップパスワード', { exact: true }).fill('Backup123!');
  const downloaded = a.waitForEvent('download');
  await a.getByLabel('バックアップパスワード（確認・作成時のみ）', { exact: true }).fill('Backup123!');
  await a.getByRole('button', { name: 'バックアップを保存', exact: true }).click();
  const download = await downloaded, bytes = await readFile(await download.path());
  assert.equal(bytes.subarray(0, 8).toString('hex'), '4c4f57414e424b01');
  assert.equal(bytes.includes(Buffer.from(message)), false, 'Backup is sealed');
  await a.getByLabel('バックアップパスワード', { exact: true }).fill('Backup123!');
  await a.locator('input[type="file"]').setInputFiles({ name: 'local.backup', mimeType: 'application/octet-stream', buffer: bytes });
  await a.getByRole('alert').filter({ hasText: '件をこのブラウザに復元しました' }).waitFor({ timeout: 30000 });
  console.log('PASS: profile edit and encrypted backup export/restore.');
  assert.deepEqual(failures, [], 'No browser runtime errors');
} catch (error) {
  for (const page of pages) console.error(await page.locator('[role="alert"]').allTextContents());
  console.error(failures);
  for (const page of pages) if (!page.isClosed()) console.error(await page.locator('body').innerText());
  throw error;
} finally {
  await browser.close();
}
