import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// 遅い回線でも更新が終わること（全体の時間ではなく、受け取りが止まったときだけ打ち切る）を確かめる。

const dir = await mkdtemp(join(tmpdir(), 'rinowa-download-'));
const original = globalThis.fetch;
try {
  const outfile = join(dir, 'shellUpdate.mjs');
  await build({ entryPoints: [resolve('src/shellUpdate.ts')], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' });
  const { latestShellRelease } = await import(pathToFileURL(outfile).href);
  const release = JSON.stringify({ version: '3.9.9', revision: 'a'.repeat(20) });
  const bytes = new TextEncoder().encode(release);

  // 6つに分け、4秒おきに届く（合計20秒＝以前の15秒の制限を超える）。
  const trickle = (gapMs, parts) => new Response(new ReadableStream({
    async start(controller) {
      const size = Math.ceil(bytes.length / parts);
      for (let index = 0; index < parts; index++) {
        await new Promise(resolve => setTimeout(resolve, gapMs));
        controller.enqueue(bytes.slice(index * size, (index + 1) * size));
      }
      controller.close();
    },
  }), { status: 200 });
  globalThis.fetch = async () => trickle(4000, 6);
  const started = Date.now();
  const found = await latestShellRelease();
  assert.equal(found.version, '3.9.9');
  assert.ok(Date.now() - started > 15000, '15秒を超えても、進んでいれば最後まで受け取る');
  console.log('PASS 少しずつでも進んでいれば、15秒を超えても更新の確認を終えられる');

  globalThis.fetch = async (_url, init) => new Response(new ReadableStream({
    start(controller) { controller.enqueue(bytes.slice(0, 3)); init.signal.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError'))); },
  }));
  const stalledAt = Date.now();
  await assert.rejects(latestShellRelease(), /ダウンロードが止まりました/);
  const waited = Date.now() - stalledAt;
  assert.ok(waited >= 19000 && waited < 30000, `止まって20秒で打ち切る（実測 ${waited}ms）`);
  console.log('PASS 受け取りが20秒止まったら、日本語のメッセージで打ち切る');
} finally {
  globalThis.fetch = original;
  await rm(dir, { recursive: true, force: true });
}
