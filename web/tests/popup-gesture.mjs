import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Safari は、タップのあとに非同期の処理を挟むと、ポップアップを開かせない。
// アカウント削除の本人確認で、それが起きていた（IndexedDB の確認が先に走っていた）。
// ポップアップを開く処理は、タップの直後、最初の await より前に呼ぶ。

// 1. 削除の処理が、本人確認を最初の await より前に始めていること。
const source = await readFile('src/Account.tsx', 'utf8');
const start = source.indexOf('async function removeAccount(');
assert.ok(start >= 0, 'removeAccount が見つからない');
// コメントに書かれた「await」という語は数えない。
const body = source.slice(start, source.indexOf('\n  }\n', start))
  .split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
const begin = body.indexOf('beginDeletionProof(');
const firstAwait = body.indexOf('await ');
assert.ok(begin >= 0, '本人確認を始めていない');
assert.ok(firstAwait < 0 || begin < firstAwait, '本人確認のポップアップより前に await がある（Safari で止まる）');
console.log('PASS 削除では、本人確認が最初の await より前に始まる');

// 2. 本人確認の開始そのものが、同じ瞬間にポップアップを開くこと。
const stubs = {
  './googleLogin': 'export const googleCredential = () => { globalThis.opened.push("popup"); return new Promise(() => {}); };',
  'firebase/auth': 'export const EmailAuthProvider = {}; export const OAuthProvider = class {}; export const reauthenticateWithCredential = (user, credential) => credential; export const reauthenticateWithPopup = () => { globalThis.opened.push("popup"); return new Promise(() => {}); };',
};
const dir = await mkdtemp(join(tmpdir(), 'rinowa-popup-'));
try {
  const outfile = join(dir, 'proof.mjs');
  await build({
    entryPoints: [resolve('src/accountReauthentication.ts')], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
    plugins: [{ name: 'stubs', setup(b) {
      b.onResolve({ filter: /.*/ }, args => stubs[args.path] ? { path: args.path, namespace: 'stub' } : null);
      b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
    } }],
  });
  const { beginDeletionProof } = await import(pathToFileURL(outfile).href);
  for (const [method, provider] of [['google.com', 'google.com'], ['apple.com', 'apple.com'], ['oidc.line', 'oidc.line']]) {
    globalThis.opened = [];
    const user = { providerData: [{ providerId: provider }] };
    beginDeletionProof(user, method, '');
    // await を挟まず、呼んだその場でポップアップが開いている。
    assert.deepEqual(globalThis.opened, ['popup'], `${method}: ポップアップが同じ瞬間に開かない`);
  }
  console.log('PASS Google・Apple・LINE のどれも、呼んだ瞬間にポップアップを開く');
} finally {
  await rm(dir, { recursive: true, force: true });
}
