import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// 送信の列: 書いた順に届くこと、途中で閉じても残ること、断られたものを繰り返さないこと。ブラウザなしで確かめる。
const stubs = {
  './firebase': 'export const db = {}; export const auth = { currentUser: { uid: "me", getIdToken: async () => "tok" } };',
  './attestation': 'export const appCheckHeaders = async () => ({});',
  './accountStorage': 'export const checkActiveOwner = async () => {};',
  './firebase-config.json': 'export default { projectId: "demo" };',
  './notifications': 'export const notifyPeers = async (c, t, k, id) => { globalThis.notified.push(id); };',
  './outbox': 'export const updateOutbox = async (owner, change) => { globalThis.saved = change(globalThis.saved); };',
  'firebase/firestore': 'export const doc = (_d, ...p) => p.join("/"); export const getDocFromServer = async path => globalThis.lookup(path);',
};
const dir = await mkdtemp(join(tmpdir(), 'rinowa-queue-'));
const outfile = join(dir, 'queue.mjs');
await build({ entryPoints: [resolve('src/sendQueue.ts')], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
  define: { 'import.meta.env.VITE_FIREBASE_EMULATOR': '"0"' },
  plugins: [{ name: 'stubs', setup(b) {
    b.onResolve({ filter: /.*/ }, args => stubs[args.path] ? { path: args.path, namespace: 'stub' } : null);
    b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
  } }] });
const before = globalThis.fetch;
const realTimeout = globalThis.setTimeout;
try {
  // 待ち時間は短くする（順番だけを見る）。
  globalThis.setTimeout = (run, ms, ...rest) => realTimeout(run, Math.min(ms, ms >= 8000 ? ms : 20), ...rest);
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
  const { SendQueue, resumable } = await import(pathToFileURL(outfile).href);
  const setup = (encrypt = async (_c, _m, text) => `sealed:${JSON.parse(text).b}`) => {
    globalThis.saved = []; globalThis.notified = []; const seen = new Map();
    const queue = new SendQueue({ engine: () => ({ encrypt }), owner: () => 'me', sealed() {}, changed: row => seen.set(row.id, row) });
    return { queue, seen };
  };
  const row = (id, conversation = 'c1', extra = {}) => ({ id, owner: 'me', conversation, members: ['me', 'you'], content: { t: 'text', b: id }, sentAt: Date.now(), delivery: 'sending', ...extra });
  const accepted = () => new Response(JSON.stringify({ commitTime: new Date().toISOString(), writeResults: [{}] }));
  const idOf = init => JSON.parse(init.body).writes[0].update.name.split('/').at(-1);

  { // 先のものが通信のやり直しをしていても、後のものが追い越さない。別の会話は待たせない。
    const { queue } = setup(), arrived = []; let drops = 3;
    globalThis.fetch = async (_url, init) => { const id = idOf(init); if (id === 'm1' && drops-- > 0) throw new TypeError('Failed to fetch'); arrived.push(id); return accepted(); };
    await Promise.all([queue.send(row('m1')), queue.send(row('m2')), queue.send(row('other', 'c2')), queue.send(row('m3'))]);
    assert.deepEqual(arrived.filter(id => id !== 'other'), ['m1', 'm2', 'm3']);
    assert.ok(arrived.indexOf('other') < arrived.indexOf('m1'));
    await new Promise(r => realTimeout(r, 30));
    assert.deepEqual(notified.filter(id => id !== 'other'), ['m1', 'm2', 'm3']);
    assert.equal(saved.length, 0, '届いて知らせたら、控えから消える');
    console.log('PASS messages in one conversation arrive in the order they were written, even through failures.');
  }
  { // 列に並んでいるだけのものも、もう控えにある。
    const { queue } = setup(); let open; const gate = new Promise(r => { open = r; });
    globalThis.fetch = async () => { await gate; return accepted(); };
    const all = [queue.send(row('w1')), queue.send(row('w2'))];
    await new Promise(r => realTimeout(r, 20));
    assert.deepEqual(saved.map(item => item.id), ['w1', 'w2']); open(); await Promise.all(all);
    console.log('PASS a message waiting its turn is already on disk.');
  }
  { // 断られたものは1回で止め、自動の送り直しの対象にしない。後ろのものは続ける。
    const { queue, seen } = setup(); let calls = 0;
    globalThis.fetch = async (_url, init) => { if (idOf(init) === 'no') { calls++; return new Response('{}', { status: 403 }); } return accepted(); };
    const refused = queue.send(row('no')), next = queue.send(row('yes'));
    await assert.rejects(refused, /送信できません/); await next;
    assert.equal(calls, 1); assert.equal(seen.get('no').delivery, 'failed'); assert.equal(resumable(seen.get('no')), false);
    console.log('PASS a refused message stops once and does not block the ones behind it.');
  }
  { // 相手の準備や通信で封ができないときは、待ってやり直す。
    let tries = 0;
    const { queue } = setup(async () => { if (++tries < 3) throw Object.assign(new Error('まだ'), { name: 'PeerNotReadyError' }); return 'sealed'; });
    globalThis.fetch = async () => accepted(); await queue.send(row('later')); assert.equal(tries, 3);
    console.log('PASS sealing is retried while the peer is not ready.');
  }
  { // 返事だけ失われた古い1件は、送り直さず送信済みにする。
    const { queue, seen } = setup(); globalThis.fetch = async () => { throw Error('must not send'); };
    globalThis.lookup = async () => ({ exists: () => true, data: () => ({ senderId: 'me', sentAt: { toMillis: () => 5 } }) });
    const old = row('old', 'c1', { sentAt: Date.now() - 3600000 }); globalThis.saved = [old];
    assert.equal(resumable(old), false); await queue.settle(old);
    assert.equal(seen.get('old').acknowledgedAt, 5); assert.equal(saved.length, 0); assert.deepEqual(notified, [], '古い通知は鳴らさない');
    console.log('PASS an old message that did arrive is settled, not sent again.');
  }
} finally {
  globalThis.fetch = before; globalThis.setTimeout = realTimeout; delete globalThis.window; delete globalThis.document;
  await rm(dir, { recursive: true, force: true });
}
