import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// メールの認証コードを扱う通信を、ブラウザなしで確かめる。

const stubs = {
  './attestation': 'export const appCheckHeaders = async () => ({ "X-Firebase-AppCheck": "test" });',
  './firebase': 'export const db = { app: { options: { projectId: "demo" } } };',
};
const stubPlugin = {
  name: 'stubs',
  setup(b) {
    b.onResolve({ filter: /.*/ }, args => stubs[args.path] ? { path: args.path, namespace: 'stub' } : null);
    b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
  },
};
const dir = await mkdtemp(join(tmpdir(), 'rinowa-device-verification-'));
async function load(emulator) {
  const outfile = join(dir, `client-${emulator ? 'emulator' : 'live'}.mjs`);
  await build({
    entryPoints: [resolve('src/deviceVerification.ts')], outfile, bundle: true, platform: 'node', format: 'esm',
    plugins: [stubPlugin], logLevel: 'silent',
    define: { 'import.meta.env.VITE_FIREBASE_EMULATOR': JSON.stringify(emulator ? '1' : '0') },
  });
  return import(pathToFileURL(outfile).href);
}
const user = { uid: 'u1', getIdToken: async () => 'id-token' };
const original = globalThis.fetch;
const curve = 'A'.repeat(43), sign = 'S'.repeat(43);
function respond(handler) {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init, body: init?.body ? JSON.parse(init.body) : null }); return handler(calls.at(-1)); };
  return calls;
}
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });

try {
  const live = await load(false);
  let calls = respond(() => json({ verified: true }));
  assert.equal(await live.deviceStatus(user, 'DEV', curve, sign), true);
  assert.equal(calls[0].url, '/api/device-verify.php');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer id-token');
  assert.equal(calls[0].init.headers['X-Requested-With'], 'XmlHttpRequest');
  assert.equal(calls[0].init.headers['X-Firebase-AppCheck'], 'test');
  assert.deepEqual(calls[0].body, { kind: 'status', device: 'DEV', curve25519: curve, ed25519: sign, label: 'ブラウザ', platform: 'web' });
  console.log('PASS 確認済みかを、ログインの証明つきで問い合わせる');

  calls = respond(() => json({ ok: true, retryAfter: 60 }));
  assert.equal(await live.requestDeviceCode(user, 'DEV', curve), 60);
  assert.equal(calls[0].body.kind, 'request');
  assert.equal(calls[0].body.code, undefined);
  console.log('PASS コードの送信を頼み、次に送れるまでの秒数を受け取る');

  calls = respond(() => json({ verified: false, reason: 'expired' }));
  assert.deepEqual(await live.verifyDeviceCode(user, 'DEV', curve, '123456', sign), { verified: false, reason: 'expired' });
  assert.deepEqual(calls[0].body, { kind: 'verify', device: 'DEV', curve25519: curve, code: '123456', ed25519: sign, label: 'ブラウザ', platform: 'web' });
  respond(() => json({ verified: true }));
  assert.deepEqual(await live.verifyDeviceCode(user, 'DEV', curve, '123456', sign), { verified: true });
  console.log('PASS コードの結果を、理由つきで受け取る');

  respond(() => json({ error: 'mail_limit' }, 429, { 'Retry-After': '120' }));
  const limited = await live.requestDeviceCode(user, 'DEV', curve).then(() => null, error => error);
  assert.ok(limited instanceof live.DeviceVerificationError);
  assert.equal(limited.status, 429);
  assert.equal(limited.retryAfter, 120);
  respond(() => json({ error: 'service_unavailable' }, 503));
  assert.ok(await live.deviceStatus(user, 'DEV', curve, sign).then(() => false, error => error.status === 503), '確認できなければ失敗を返す');
  console.log('PASS 回数制限は待ち時間つきのエラーになり、確認できないときは失敗として返す');

  const secret = 'a'.repeat(64);
  calls = respond(() => json({ devices: [{ device: 'DEV', label: 'Chrome（Windows）', platform: 'web', verifiedAt: '2026-10-11T00:00:00Z', current: true }] }));
  const rows = await live.listDevices(user, 'DEV', curve, secret);
  assert.deepEqual(calls[0].body, { kind: 'list', device: 'DEV', curve25519: curve, secret });
  assert.equal(rows[0].label, 'Chrome（Windows）');
  calls = respond(() => json({ revoked: true }));
  assert.equal(await live.revokeDevice(user, 'DEV', curve, 'OLD', secret), true);
  assert.deepEqual(calls[0].body, { kind: 'revoke', device: 'DEV', curve25519: curve, target: 'OLD', secret });
  calls = respond(() => json({ removed: true }));
  assert.equal(await live.unregisterPushDevice(user, 'DEV', curve, 'web-123', secret), true);
  assert.deepEqual(calls[0].body, { kind: 'unregister-push', device: 'DEV', curve25519: curve, pushDevice: 'web-123', secret });
  calls = respond(() => json({ token: 'minted' }));
  assert.equal(await live.openDeviceSession(user, 'DEV', curve, secret), 'minted');
  assert.deepEqual(calls[0].body, { kind: 'session', device: 'DEV', curve25519: curve, secret });
  calls = respond(() => json({ deleted: true }));
  await live.deleteAccount(user, 'DEV', curve, secret, 'fresh-proof');
  assert.deepEqual(calls[0].body, { kind: 'delete-account', device: 'DEV', curve25519: curve, secret });
  assert.equal(calls[0].init.headers.Authorization, 'Bearer fresh-proof', '退会には、本人確認の直後の証明を使う');
  respond(() => json({ error: 'not_trusted' }, 403));
  assert.equal(await live.revokeDevice(user, 'DEV', curve, 'OLD', secret).then(() => 0, error => error.status), 403);
  console.log('PASS 端末の一覧・取り消し・通知解除・退会削除は、自分の端末ID・公開鍵・合言葉を添えて頼む');

  const labelFile = join(dir, 'label.mjs');
  await build({ entryPoints: [resolve('src/deviceLabel.ts')], outfile: labelFile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' });
  const { deviceLabel } = await import(pathToFileURL(labelFile).href);
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'), 'Safari（iPhone）');
  assert.equal(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0'), 'Edge（Windows）');
  assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36'), 'Chrome（Android）');
  assert.equal(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0'), 'Firefox（Mac）');
  assert.equal(deviceLabel('something'), 'ブラウザ');
  console.log('PASS 一覧に出す名前を、ブラウザと機種からおおまかに付ける');

  // エミュレータでは、サーバーと同じ判定を Firestore の管理者権限で再現する。
  const emulator = await load(true);
  const documents = new Map();
  const patches = [];
  const store = respond(({ url, init }) => {
    const parsed = new URL(url);
    const path = parsed.pathname.split('/documents/')[1];
    assert.equal(init.headers.Authorization, 'Bearer owner');
    if (init.method === 'PATCH') { patches.push({ path, url, body: JSON.parse(init.body) }); documents.set(path.split('?')[0], JSON.parse(init.body)); return json({}); }
    if (init.method === 'DELETE') { documents.delete(path.split('?')[0]); return json({}); }
    if (path.endsWith('/trustedDevices') || path.endsWith('/cryptoDevices') || path.endsWith('/devices')) {
      const prefix = path + '/';
      const found = [...documents.entries()].filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'));
      const slice = parsed.searchParams.get('pageSize') === '1' ? found.slice(0, 1) : found;
      return slice.length ? json({ documents: slice.map(([key, value]) => ({ name: `projects/demo/databases/(default)/documents/${key}`, ...value })) }) : json({});
    }
    return documents.has(path) ? json(documents.get(path)) : new Response('{}', { status: 404 });
  });
  const firstStatus = await emulator.checkDeviceStatus(user, 'DEV1', curve, sign);
  assert.equal(firstStatus.verified, true, 'アカウントで最初の端末は確認なしで通る');
  assert.match(firstStatus.secret ?? '', /^[0-9a-f]{64}$/, '最初の端末へ64桁の合言葉を自動発行する');
  const dev1Secret = firstStatus.secret;
  assert.equal(patches.length, 1);
  assert.match(patches[0].url, /updateMask\.fieldPaths=curvePattern/);
  assert.match(patches[0].url, /updateMask\.fieldPaths=secretHash/);
  assert.equal(await emulator.deviceStatus(user, 'DEV2', curve, sign), false, '2台目は確認が要る');
  assert.equal(patches.length, 1, '通らなかった端末は記録しない');
  assert.equal(await emulator.deviceStatus(user, 'DEV1', curve, sign), true);
  assert.equal(await emulator.deviceStatus(user, 'DEV1', 'B'.repeat(43), sign), false, '同じIDで公開鍵が違えば通らない');
  // 合言葉無しの list/revoke はエミュレータでも 403
  assert.equal(await emulator.listDevices(user, 'DEV1', curve, '').then(() => 0, error => error.status), 403, '合言葉無しの端末一覧は403');
  assert.equal((await emulator.listDevices(user, 'DEV1', curve, dev1Secret)).length, 1, '合言葉が一致すれば一覧を取得できる');
  assert.deepEqual(await emulator.verifyDeviceCode(user, 'DEV2', curve, '111111', sign), { verified: false, reason: 'wrong' });
  assert.equal(patches.length, 1, '違うコードでは記録しない');
  const dev2Verified = await emulator.verifyDeviceCode(user, 'DEV2', 'a+b/c'.padEnd(43, 'x'), '000000', sign);
  assert.equal(dev2Verified.verified, true);
  assert.match(dev2Verified.secret ?? '', /^[0-9a-f]{64}$/, 'メール確認後にも合言葉を発行する');
  assert.equal(patches.length, 2);
  assert.equal(patches[1].body.fields.curvePattern.stringValue, 'a\\+b\\\\?/c' + 'x'.repeat(38), 'サーバーと同じ照合パターン');
  assert.equal(await emulator.requestDeviceCode(user, 'DEV2', curve), 60);
  const dev3Verified = await emulator.verifyDeviceCode(user, 'DEV3', curve, '000000', 'e+d/f'.padEnd(43, 'z'));
  assert.equal(dev3Verified.verified, true);
  assert.equal(patches[2].body.fields.ed25519Pattern.stringValue, 'e\\+d\\\\?/f' + 'z'.repeat(38), 'ed25519 公開鍵の照合パターンも記録する');
  documents.set('users/u1/devices/web-push-1', { fields: { fcmToken: { stringValue: 'tok' } } });
  assert.equal(await emulator.unregisterPushDevice(user, 'DEV1', curve, 'web-push-1', dev1Secret), true);
  assert.equal(documents.has('users/u1/devices/web-push-1'), false, '合言葉付きで通知登録を削除できる');
  assert.ok(store.every(call => call.url.startsWith('http://127.0.0.1:8080/')), 'エミュレータでは本番へ通信しない');
  console.log('PASS エミュレータでは、サーバーと同じ判定（最初の端末は確認なし、2台目から確認）を再現する');
} finally {
  globalThis.fetch = original;
  await rm(dir, { recursive: true, force: true });
}
