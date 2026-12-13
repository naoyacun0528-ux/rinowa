import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// アカウント削除でのドライブのバックアップ選択を、ブラウザなしで確かめる。
// 重い依存（Firebase、Googleログイン）は空の部品に差し替える。

const stubs = {
  './attestation': 'export const appCheckHeaders = async () => ({});',
  './firebase': 'export const auth = { currentUser: null }; export const db = {};',
  './backupDestination': 'export const rememberDestination = async () => {};',
  './googleLogin': 'export const googleCredential = async () => null;',
  'firebase/auth': 'export const EmailAuthProvider = {}; export const OAuthProvider = class {}; export const reauthenticateWithCredential = async () => {}; export const reauthenticateWithPopup = async () => {};',
};
const stubPlugin = {
  name: 'stubs',
  setup(b) {
    b.onResolve({ filter: /.*/ }, args => stubs[args.path] ? { path: args.path, namespace: 'stub' } : null);
    b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
  },
};
const dir = await mkdtemp(join(tmpdir(), 'rinowa-drive-erase-'));
async function load(source, name) {
  const outfile = join(dir, name + '.mjs');
  await build({
    stdin: { contents: source, resolveDir: resolve('src'), loader: 'tsx' },
    outfile, bundle: true, platform: 'node', format: 'esm',
    jsx: 'automatic', plugins: [stubPlugin], logLevel: 'silent', loader: { '.json': 'json' },
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  return import(pathToFileURL(outfile).href);
}

try {
  const { render: renderDeletion } = await load(`
    import { renderToStaticMarkup } from 'react-dom/server';
    import { createElement } from 'react';
    import { AccountDeletion } from './AccountDeletion';
    export const render = (user, driveEmail) =>
      renderToStaticMarkup(createElement(AccountDeletion, { user, busy: false, driveEmail, onDelete() {} }));
  `, 'deletion');
  const user = { providerData: [{ providerId: 'google.com' }] };
  const render = driveEmail => renderDeletion(user, driveEmail);

  const without = render(null);
  assert.ok(!without.includes('type="radio"'), 'ドライブ未連携なら選択肢を出さない');
  const withDrive = render('person@example.test');
  assert.equal((withDrive.match(/type="radio"/g) || []).length, 2);
  assert.ok(withDrive.includes('person@example.test'));
  // 既定は「残す」。本人が選ぶまで何も消さない。
  assert.match(withDrive, /<input type="radio"[^>]*checked=""[^>]*\/>バックアップを残す/);
  assert.doesNotMatch(withDrive, /checked=""[^>]*\/>バックアップも削除する/);
  console.log('PASS 削除画面: 連携時だけ選択肢が出て、既定は残す');

  const { deleteAllDrive } = await load("export { deleteAllDrive } from './drive';", 'drive');
  const original = globalThis.fetch;
  async function run(responses) {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || 'GET' });
      return responses(String(url), init.method || 'GET');
    };
    try { return { calls, result: await deleteAllDrive('token').then(value => ({ value }), error => ({ error })) }; }
    finally { globalThis.fetch = original; }
  }
  const json = body => new Response(JSON.stringify(body), { status: 200 });
  const listing = { files: [
    { id: 'a', name: 'rinowa-v1-1700000000000.backup', modifiedTime: '2026-10-01T00:00:00Z', size: '10' },
    { id: 'b', name: 'rinowa-1600000000000.backup', modifiedTime: '2026-09-01T00:00:00Z', size: '10' },
    { id: 'c', name: 'rinowa-notes.txt', modifiedTime: '2026-09-01T00:00:00Z', size: '1' },
  ] };

  const ok = await run((url, method) => method === 'DELETE' ? new Response(null, { status: url.endsWith('/b') ? 404 : 204 }) : json(listing));
  assert.equal(ok.result.value, 1, '404 は消えているものとして数えない');
  assert.deepEqual(ok.calls.filter(call => call.method === 'DELETE').map(call => call.url.split('/').pop()), ['a', 'b']);
  console.log('PASS バックアップだけを消し、他のファイルには触れない');

  const failed = await run((url, method) => method === 'DELETE' ? new Response('no', { status: 403 }) : json(listing));
  assert.ok(failed.result.error, '1件でも消せなければ失敗にする');
  assert.equal(failed.calls.filter(call => call.method === 'DELETE').length, 1, '失敗したらそこで止める');
  console.log('PASS 削除の失敗は成功扱いにしない');
} finally {
  await rm(dir, { recursive: true, force: true });
}
