// 取り消された端末が、メールの確認をやり直したあと、また受け取れて送れること。
// サーバーは取り消しで公開鍵を消す。暗号の部品は「公開済み」と覚えたままなので、出し直さないと相手から見えない。
import { browserExecutable } from './browser.mjs';
import { admin, anotherDevice, engineDevice, store } from './accounts.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const timer = setTimeout(() => { console.error('revoked-return timeout'); void browser.close(); }, 150000);
const row = async (uid, device) => (await (await fetch(`${store}/users/${uid}/cryptoDevices/${device}`, { headers: admin })).json()).fields;
const published = async (uid, device) => (await row(uid, device))?.json?.stringValue;
const reopen = page => page.evaluate(async () => {
  await window.engine.close();
  const { WebCrypto } = await import('/app/src/crypto.ts');
  window.engine = await WebCrypto.open(window.owner);
  await window.engine.ensureTrusted();
});
const start = page => page.evaluate(async () => { await window.engine.receive(); await window.engine.pump(); });
try {
  const [phone, peer] = await Promise.all([engineDevice(browser, 'revoked-owner'), engineDevice(browser, 'revoked-peer')]);
  const tablet = await anotherDevice(browser, phone.email);
  const original = await published(tablet.uid, tablet.device);
  assert(original, '最初は公開されている');
  const fallback = (await row(tablet.uid, tablet.device)).fallback?.stringValue;
  assert(fallback, 'fallback key も公開されている');

  assert(await phone.page.evaluate(device => window.engine.revokeDevice(device), tablet.device));
  assert.equal(await published(tablet.uid, tablet.device), undefined, '取り消すと公開鍵が消える');

  // メールのコードで確認し直して、開き直す。
  assert.equal(await tablet.page.evaluate(async () => (await window.engine.submitDeviceCode('000000')).verified), true);
  await reopen(tablet.page);
  await start(tablet.page);
  const again = await published(tablet.uid, tablet.device);
  assert(again, '確認し直した端末は、公開鍵を出し直す');
  const identity = json => JSON.stringify([JSON.parse(json).keys, JSON.parse(json).device_id, JSON.parse(json).user_id, JSON.parse(json).algorithms]);
  assert.equal(identity(again), identity(original), '身元は変えない');

  assert.equal((await row(tablet.uid, tablet.device)).fallback?.stringValue, fallback, 'ワンタイム鍵が尽きたときの鍵も出し直す');

  const room = `revoked-${Date.now()}`, members = [phone.uid, peer.uid];
  const sealed = await peer.page.evaluate(({ room, members }) => window.engine.encrypt(room, members, 'after-return'), { room, members });
  await tablet.page.evaluate(() => window.engine.receive());
  assert.equal(await tablet.page.evaluate(({ room, sender, sealed }) => window.engine.decrypt(room, sender, sealed), { room, sender: peer.uid, sealed }), 'after-return');
  const back = await tablet.page.evaluate(({ room, members }) => window.engine.encrypt(room, members, 'from-returned'), { room, members });
  await peer.page.evaluate(() => window.engine.receive());
  assert.equal(await peer.page.evaluate(({ room, sender, sealed }) => window.engine.decrypt(room, sender, sealed), { room, sender: tablet.uid, sealed: back }), 'from-returned');
  console.log('PASS a revoked device that verified again can receive and send.');
} finally { clearTimeout(timer); await browser.close(); }
