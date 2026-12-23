import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// 通信が悪いときの送信（自動のやり直し）と、英語の通信エラーを日本語にする部分を、ブラウザなしで確かめる。

const stubs = {
  './firebase': 'export const auth = { currentUser: { uid: "me", getIdToken: async () => "tok" } };',
  './attestation': 'export const appCheckHeaders = async () => ({});',
  './accountStorage': 'export const checkActiveOwner = async () => {};',
  './firebase-config.json': 'export default { projectId: "demo" };',
};
const stubPlugin = {
  name: 'stubs',
  setup(b) {
    b.onResolve({ filter: /.*/ }, args => stubs[args.path] ? { path: args.path, namespace: 'stub' } : null);
    b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: args.path.endsWith('.json') ? 'js' : 'js' }));
  },
};
const dir = await mkdtemp(join(tmpdir(), 'rinowa-send-'));
async function load(entry, name) {
  const outfile = join(dir, `${name}.mjs`);
  await build({ entryPoints: [resolve(entry)], outfile, bundle: true, platform: 'node', format: 'esm', plugins: [stubPlugin], logLevel: 'silent',
    define: { 'import.meta.env.VITE_FIREBASE_EMULATOR': '"0"' } });
  return import(pathToFileURL(outfile).href);
}
const original = { fetch: globalThis.fetch, window: globalThis.window, navigator: globalThis.navigator };
try {
  // ---- 断られ続ける購読は、だんだん間を空けてつなぎ直す
  {
    const { keepListening } = await load('src/resilience.ts', 'resilience');
    const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, now: Date.now };
    const waits = [], attempts = []; let now = 0, next = null, refuse;
    globalThis.setTimeout = (run, ms) => { waits.push(ms); next = run; return 1; };
    globalThis.clearTimeout = () => {};
    Date.now = () => now;
    try {
      const stop = keepListening(failed => { refuse = failed; return () => {}; }, (_, attempt) => attempts.push(attempt));
      for (let i = 0; i < 4; i++) { refuse(new Error('denied')); now += waits.at(-1); next(); }
      assert.deepEqual(waits, [2000, 4000, 8000, 16000]);
      assert.deepEqual(attempts, [1, 2, 3, 4], '続いていることを数えられる');
      now += 60000; refuse(new Error('lost'));
      assert.equal(waits.at(-1), 2000, 'しばらく続いたあとの切断は、すぐつなぎ直す');
      stop();
    } finally { Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout }); Date.now = real.now; }
    console.log('PASS a refused listener backs off instead of hammering, and a long-lived one reconnects quickly.');
  }
  // ---- 日本語にする
  const { friendlyMessage } = await load('src/errorText.ts', 'errorText');
  const abort = new DOMException('signal is aborted without reason', 'AbortError');
  assert.match(friendlyMessage(abort), /通信が時間内に終わりませんでした/);
  assert.match(friendlyMessage(new Error('signal is aborted without reason')), /通信が時間内/);
  assert.match(friendlyMessage(new TypeError('Failed to fetch')), /通信できませんでした/);
  assert.match(friendlyMessage(new TypeError('Load failed')), /通信できませんでした/);
  assert.equal(friendlyMessage(new Error('ダウンロードが止まりました。')), 'ダウンロードが止まりました。');
  assert.equal(friendlyMessage(new Error('Missing or insufficient permissions.')), 'うまくいきませんでした。もう一度お試しください。');
  assert.equal(friendlyMessage(new Error('boom'), '保存できませんでした'), '保存できませんでした');
  console.log('PASS 英語の通信エラー（signal is aborted など）を日本語にし、日本語の文面はそのまま出す');

  // ---- 送信のやり直し
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
  const { commitMessage } = await load('src/messageCommit.ts', 'commit');
  const row = { id: 'm1', owner: 'me', conversation: 'c1', ciphertext: '{"x":1}' };
  const ok = { writeResults: [{ transformResults: [{ timestampValue: '2026-10-11T00:00:00Z' }] }], commitTime: '2026-10-11T00:00:01Z' };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

  let calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), method: init?.method || 'GET' }); return calls.length === 1 ? Promise.reject(new TypeError('Failed to fetch')) : json(ok); };
  assert.equal(await commitMessage(row, new AbortController().signal), Date.parse('2026-10-11T00:00:00Z'));
  assert.equal(calls.length, 2, '通信が切れても、利用者に失敗を見せる前に自動でやり直す');
  console.log('PASS 通信が一度切れても、自動でやり直して送信できる');

  calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), method: init?.method || 'GET' });
    if (calls.length === 1) return json({}, 503);
    if (calls.length === 2) return json({}, 409);
    return json({ fields: { senderId: { stringValue: 'me' }, sentAt: { timestampValue: '2026-10-11T00:00:05Z' } } }); };
  assert.equal(await commitMessage(row, new AbortController().signal), Date.parse('2026-10-11T00:00:05Z'));
  assert.ok(calls[2].url.endsWith('/conversations/c1/messages/m1') && calls[2].method === 'GET', '前の送信が届いていたなら、二重に送らず、その送信済みの時刻を使う');
  console.log('PASS 前の送信が実は届いていたときは、二重に送らず送信済みとして扱う');

  calls = [];
  globalThis.fetch = async () => { calls.push(1); return json({}, 403); };
  await assert.rejects(commitMessage(row, new AbortController().signal), /送信できません/);
  assert.equal(calls.length, 1, '権限が無い失敗はやり直さない');
  console.log('PASS 権限が無い失敗は、やり直さずにすぐ知らせる');

  calls = [];
  const stop = new AbortController();
  globalThis.fetch = async () => { calls.push(1); stop.abort(); return Promise.reject(new TypeError('Failed to fetch')); };
  await assert.rejects(commitMessage(row, stop.signal));
  assert.equal(calls.length, 1, '画面を閉じたら、やり直しを続けない');
  console.log('PASS 画面を閉じたら、やり直しを続けない');
} finally {
  globalThis.fetch = original.fetch;
  if (original.window === undefined) delete globalThis.window; else globalThis.window = original.window;
  await rm(dir, { recursive: true, force: true });
}
