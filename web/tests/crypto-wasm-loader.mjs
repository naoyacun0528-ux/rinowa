import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// 暗号ライブラリ（wasm）を、種類に関係なくバイト列として読み、SDKには application/wasm として渡すことを確かめる。

const stub = `export async function initAsync(url) {
  const reply = await fetch(url);
  globalThis.sdkSaw = { type: reply.headers.get('Content-Type'), size: (await reply.arrayBuffer()).byteLength };
}`;
const dir = await mkdtemp(join(tmpdir(), 'rinowa-wasm-'));
const original = globalThis.fetch;
try {
  const outfile = join(dir, 'loader.mjs');
  await build({
    entryPoints: [resolve('src/cryptoWasm.ts')], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
    plugins: [{ name: 'sdk', setup(b) { b.onResolve({ filter: /^@matrix-org\/matrix-sdk-crypto-wasm$/ }, () => ({ path: 'sdk', namespace: 'stub' })); b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: stub, loader: 'js' })); } }],
  });
  const { loadCryptoWasm } = await import(pathToFileURL(outfile).href);
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  const failing = globalThis.fetch;
  await assert.rejects(loadCryptoWasm('https://example.test/assets/y.wasm'));
  assert.equal(globalThis.fetch, failing, '取得に失敗しても fetch は書き換えたままにしない');
  console.log('PASS 取得に失敗しても、fetch を書き換えたままにしない');

  const calls = [];
  globalThis.fetch = async (input) => { calls.push(String(input)); return new Response(new Uint8Array(1234), { headers: { 'Content-Type': 'text/javascript' } }); };
  const before = globalThis.fetch;
  await loadCryptoWasm('https://example.test/assets/x.wasm');
  assert.deepEqual(globalThis.sdkSaw, { type: 'application/wasm', size: 1234 }, 'SDK には application/wasm の返事として渡す');
  assert.equal(calls.length, 1, '実際の通信は1回だけ（SDK の取得は、受け取ったバイト列で済ませる）');
  assert.equal(globalThis.fetch, before, '終わったら fetch を元に戻す');
  console.log('PASS 種類が text/javascript で届いても、SDK には application/wasm として渡せる');
  await loadCryptoWasm('https://example.test/assets/x.wasm');
  assert.equal(calls.length, 1, '読み込み済みなら、もう取りに行かない');
  console.log('PASS 失敗のあとはやり直せて、読み込み済みなら二度と取りに行かない');
} finally {
  globalThis.fetch = original;
  delete globalThis.sdkSaw;
  await rm(dir, { recursive: true, force: true });
}
