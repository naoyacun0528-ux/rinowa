// 退会が途中で止まっても、やり直せば終わること。端末の合言葉を失っていても、確認し直せること。
import { browserExecutable } from './browser.mjs';
import { admin, engineDevice, put, store, str } from './accounts.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const timer = setTimeout(() => { console.error('deletion-retry timeout'); void browser.close(); }, 120000);
const read = async path => (await (await fetch(`${store}/${path}`, { headers: admin })).json());
try {
  const [owner, peer] = await Promise.all([engineDevice(browser, 'delete-owner'), engineDevice(browser, 'delete-peer')]);
  await put(`users/${owner.uid}`, { displayName: str('退会する人'), inviteCode: str('ABCDEFGH') });
  await put('inviteCodes/ABCDEFGH', { uid: str(owner.uid) });
  await put(`users/${owner.uid}/public/photo`, {});
  const chat = await owner.page.evaluate(async ({ owner, peer }) => {
    const { fs, db } = window, now = fs.serverTimestamp();
    return (await fs.addDoc(fs.collection(db, 'conversations'), { type: 'direct', title: null, memberIds: [owner, peer], acceptedBy: [owner], createdAt: now, updatedAt: now, lastMessageAt: now, lastMessage: null })).id;
  }, { owner: owner.uid, peer: peer.uid });

  // 1回目は、最後の1手（アカウント本体の削除）で止まったことにする。
  const erase = page => page.evaluate(async () => {
    const { ensureErasable, eraseAccountData } = await import('/app/src/accountRemoval.ts');
    const { auth } = await import('/app/src/firebase.ts');
    await ensureErasable(window.engine);
    await eraseAccountData(auth.currentUser, 'ABCDEFGH');
  });
  // 端末の記録まで消えて、本体だけ残った状態も作る。
  const forget = () => Promise.all(['cryptoDevices', 'trustedDevices'].map(path => fetch(`${store}/users/${owner.uid}/${path}/${owner.device}`, { method: 'DELETE', headers: admin })));
  await erase(owner.page);
  await forget();
  await erase(owner.page);
  await forget();
  for (const path of [`users/${owner.uid}`, `users/${owner.uid}/public/photo`, 'inviteCodes/ABCDEFGH']) assert((await read(path)).error, `${path} が残っている`);
  for (const path of ['settings', 'toDevice']) assert.deepEqual((await read(`users/${owner.uid}/${path}`)).documents || [], [], path);
  assert.deepEqual((await read(`conversations/${chat}`)).fields.memberIds.arrayValue.values.map(v => v.stringValue), [peer.uid]);
  console.log('PASS erasing an account can be retried after it stopped halfway.');

  // 途中で止まったまま使い続ける人の端末は、また届くように戻る。
  await owner.page.evaluate(() => window.engine.restorePublished());
  assert((await read(`users/${owner.uid}/cryptoDevices/${owner.device}`)).fields?.json, '公開鍵を戻す');
  assert(((await read(`users/${owner.uid}/cryptoDevices/${owner.device}/oneTimeKeys?pageSize=100`)).documents || []).length > 10, 'ワンタイム鍵を戻す');
  console.log('PASS a device whose account deletion failed becomes reachable again.');

  // 合言葉だけを失った端末。
  const recovered = await peer.page.evaluate(async () => {
    const { deleteDeviceSecret } = await import('/app/src/deviceSecretStore.ts');
    const { engine } = window;
    await deleteDeviceSecret(engine.uid, engine.device, engine.identity.curve);
    const before = await engine.listDevices().then(() => 'ok', error => error.status);
    await engine.submitDeviceCode('000000');
    return { before, after: (await engine.listDevices()).length };
  });
  assert.deepEqual(recovered, { before: 403, after: 1 });
  console.log('PASS a device that lost its secret gets a new one by verifying again.');
} finally { clearTimeout(timer); await browser.close(); }
