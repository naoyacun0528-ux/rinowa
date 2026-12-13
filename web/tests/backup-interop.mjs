import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
const bundle = await build({ entryPoints: ['src/backup.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { sealBackup, openBackup } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const vectors = JSON.parse(await readFile(new URL('../../research/backup/interoperability.json', import.meta.url), 'utf8'));
for (const vector of vectors) {
  const bytes = new Uint8Array(Buffer.from(vector.sealed, 'base64'));
  assert.equal(await openBackup(bytes, vector.password), vector.plain);
  await assert.rejects(openBackup(bytes, 'Incorrect123!'));
  bytes[bytes.length - 1] ^= 1;
  await assert.rejects(openBackup(bytes, vector.password));
}
const own = await sealBackup('新しい書庫', 'Synthetic123!');
assert.equal(own.length, 40 + 16 + Buffer.byteLength('新しい書庫'));
assert.equal(await openBackup(own, 'Synthetic123!'), '新しい書庫');
const tooCostly = own.slice(); new DataView(tooCostly.buffer).setUint32(8, 10000001);
await assert.rejects(openBackup(tooCostly, 'Synthetic123!'));
// Android実装の出力も、Gradleが生成した場合に直接読み取って検証する。
try {
  const android = JSON.parse(await readFile('../android/app/build/backup-interop-android.json', 'utf8'));
  assert.equal(await openBackup(new Uint8Array(Buffer.from(android.sealed, 'base64')), android.password), android.plain);
} catch (error) { if (error.code !== 'ENOENT') throw error; }
console.log(`PASS: ${vectors.length} frozen Android/Web/legacy vectors, canonical header, tamper/password/work-factor rejection.`);
