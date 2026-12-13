// 通信が悪いときの Rinowa の速さを測る（手元のエミュレータだけ。本番にも実アカウントにも触れない）。
//
//   npx vite build --mode test && node build-worker.mjs   （dist を作り直す。公開の前には通常のビルドをやり直すこと）
//   node tests/measure-network.mjs     # outputs/measurements/ に結果を書く
//
// 【未完成】起動の数字は、Service Worker（本体の保存）を再現できておらず、信用できない（約8MBの暗号ライブラリを模擬回線越しに読み込んでしまう）。
//   送信の数字（画面に出るまで・サーバーの受け取りまで）は使える。起動は実機で測ること。
// 見るもの: ①起動（再読み込み）から会話の一覧が出るまで、②送信を押してから「送信中」が消える（サーバーが受け取る）まで、
//          ③相手の画面に届くまで。通信の速さは Chrome の回線の模擬（遅延・帯域）で変える。
// 起動は、インストール済みのアプリ（本体は Service Worker が端末に保存済み）を想定する。
// 最初に本体の保存を待ってから、回線の模擬を効かせる。
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserExecutable } from './browser.mjs';
import { verifyRegistration } from './registration-helper.mjs';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
if (!existsSync(join(dist, 'index.html'))) throw new Error('先に: npx vite build --mode test && node build-worker.mjs   （dist を作り直す。公開の前には通常のビルドをやり直すこと）');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer(async (request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://x').pathname).replace(/^\/rinowa\/app\//, '');
  const file = normalize(join(dist, path === '' ? 'index.html' : path));
  if (!file.startsWith(dist)) { response.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    response.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': path.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' }).end(body);
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(5173, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:5173/rinowa/app/';
// 回線の模擬。latency は往復の遅れ(ms)、kbps は帯域。
const profiles = [
  { name: '速い回線（模擬なし）', latency: 0, kbps: -1 },
  { name: '普通の4G', latency: 100, kbps: 9000 },
  { name: '混んだ電車（遅い3G相当）', latency: 400, kbps: 400 },
  { name: 'かなり悪い（地下の端）', latency: 1000, kbps: 100 },
];
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const results = [];
try {
  const pages = await Promise.all([browser.newContext(), browser.newContext()].map(async context => (await context).newPage()));
  const [a, b] = pages;
  async function register(page, label) {
    await page.goto(base);
    await page.getByText('新しくアカウントを作る').click();
    const email = `rinowa-measure-${label}-${Date.now()}@example.test`;
    await page.getByLabel('メールアドレス').fill(email);
    await page.getByLabel('パスワード', { exact: true }).fill('LocalTest123!');
    await page.getByLabel('パスワード（確認）').fill('LocalTest123!');
    await page.getByRole('button', { name: '確認メールを送って登録する', exact: true }).click();
    await verifyRegistration(page, email, base);
    await page.getByText('メッセージ', { exact: true }).waitFor({ timeout: 30000 });
  }
  await register(a, 'a'); await register(b, 'b');
  await b.getByRole('button', { name: 'アカウント', exact: true }).click();
  await b.waitForFunction(() => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(document.querySelector('.info-card strong')?.textContent || ''));
  const invite = (await b.locator('.info-card strong').innerText()).replace('-', '');
  await a.getByRole('button', { name: '新しい会話', exact: true }).click();
  await a.getByPlaceholder('ABCD-EFGH').fill(invite);
  await a.getByRole('button', { name: '相手を探す', exact: true }).click();
  await a.getByPlaceholder('メッセージ', { exact: true }).waitFor({ timeout: 30000 });
  await a.getByPlaceholder('メッセージ', { exact: true }).fill('hello');
  await a.getByRole('button', { name: '送信', exact: true }).click();
  await a.getByText('hello', { exact: true }).waitFor({ timeout: 30000 });
  await b.getByRole('button', { name: '戻る', exact: true }).click();
  await b.locator('.chat-item').first().click();
  await b.getByRole('button', { name: '承諾', exact: true }).click().catch(() => {});

  for (const [label, page] of [['A', a], ['B', b]]) { page.on('crash', () => console.log(`  ${label} のページが落ちた`)); page.on('close', () => console.log(`  ${label} のページが閉じた`)); page.on('pageerror', error => console.log(`  ${label} のエラー: ${error.message.slice(0, 120)}`)); }
  const seconds = ms => Math.round(ms) / 1000;
  async function shape(page, profile) {
    const session = await page.context().newCDPSession(page);
    await session.send('Network.enable');
    const bytes = profile.kbps < 0 ? -1 : profile.kbps * 125;
    await session.send('Network.emulateNetworkConditions', { offline: false, latency: profile.latency, downloadThroughput: bytes, uploadThroughput: bytes });
    return session;
  }
  const only = process.env.MEASURE_ONLY ? process.env.MEASURE_ONLY.split(',').map(Number) : null;
  for (const [index, profile] of profiles.entries()) {
    if (only && !only.includes(index)) continue;
    const row = { profile: profile.name };
    await a.goto(base); await a.locator('.chat-item').first().waitFor({ timeout: 60000 });
    // インストール済みのアプリを再現する: Service Worker を入れ、本体の保存が済んだら、それに制御された状態で起動し直す。
    await a.evaluate(async () => { await navigator.serviceWorker.register('/rinowa/app/sw.js', { scope: '/rinowa/app/', updateViaCache: 'none' }); await navigator.serviceWorker.ready; });
    await a.waitForFunction(async () => { const names = await caches.keys(); for (const name of names) if (name.startsWith('rinowa-shell-') && (await (await caches.open(name)).keys()).length > 5) return true; return false; }, null, { timeout: 120000 });
    await a.goto(base); await a.locator('.chat-item').first().waitFor({ timeout: 60000 });
    if (!(await a.evaluate(() => !!navigator.serviceWorker.controller))) console.log('  （Service Worker が制御していない: 数字はアプリの保存を使えていない）');
    const session = await shape(a, profile);
    const started = Date.now();
    // 起動中の通信を記録する（何が一覧の表示を待たせているかを見る）。MEASURE_TRACE=1 のときだけ出す。
    const trace = [];
    const note = (kind, request) => trace.push({ at: Date.now() - started, kind, url: request.url().replace(/\?.*$/, '').slice(0, 110) });
    if (process.env.MEASURE_TRACE) { a.on('request', request => note('start', request)); a.on('requestfinished', request => note('done ', request)); a.on('requestfailed', request => note('FAIL ', request)); }
    await a.goto(base, { waitUntil: 'commit' });
    const listShown = await a.locator('.chat-item').first().waitFor({ timeout: 90000 }).then(() => Date.now() - started).catch(() => null);
    row.startupToList = listShown === null ? '90秒でも出ない' : seconds(listShown);
    if (process.env.MEASURE_TRACE) for (const item of trace) console.log(`  ${String(item.at).padStart(6)}ms ${item.kind} ${item.url}`);
    await a.locator('.chat-item').first().click().catch(() => {});
    const text = `m-${profile.latency}-${Date.now()}`;
    await a.getByPlaceholder('メッセージ', { exact: true }).waitFor({ timeout: 90000 });
    await a.getByPlaceholder('メッセージ', { exact: true }).fill(text);
    const tapped = Date.now();
    await a.getByRole('button', { name: '送信', exact: true }).click();
    const shown = await a.getByText(text, { exact: true }).first().waitFor({ timeout: 90000 }).then(() => Date.now() - tapped).catch(() => null);
    const acked = await a.waitForFunction(() => !document.querySelector('.delivery-state [role="status"]'), null, { timeout: 120000 }).then(() => Date.now() - tapped).catch(() => null);
    row.sendShownOnScreen = shown === null ? null : seconds(shown);
    row.sendAcknowledged = acked === null ? '120秒でも終わらない' : seconds(acked);
    const received = await b.getByText(text, { exact: true }).first().waitFor({ timeout: 120000 }).then(() => Date.now() - tapped).catch(() => null);
    row.receivedByPeer = received === null ? '120秒でも届かない' : seconds(received);
    if (received === null) console.log('  相手の画面:', b.isClosed() ? '閉じている（試験の都合）' : JSON.stringify((await b.locator('body').innerText().catch(() => '')).slice(0, 300)));
    await session.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    results.push(row); console.log(JSON.stringify(row));
  }
} finally {
  await browser.close(); server.close();
}
const out = fileURLToPath(new URL('../../outputs/measurements/', import.meta.url));
await mkdir(out, { recursive: true });
await writeFile(join(out, `network-${new Date().toISOString().slice(0, 10)}.json`), JSON.stringify(results, null, 2));
