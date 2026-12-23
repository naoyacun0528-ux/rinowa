// 相手が細工した会話・本文で、こちらの画面が使えなくならないこと。
import { browserExecutable } from './browser.mjs';
import { engineDevice, list, put, register, str } from './accounts.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const timer = setTimeout(() => { console.error('hostile test timeout'); void browser.close(); }, 170000);
const room = (members, owner, type = 'group') => ({ type: str(type), title: str('細工'), memberIds: list(members), acceptedBy: list([owner]), createdAt: { timestampValue: new Date().toISOString() }, lastMessageAt: { timestampValue: new Date().toISOString() }, lastMessage: { nullValue: null } });
try {
  const [victim, attacker] = await Promise.all([register(browser, 'hostile-victim'), engineDevice(browser, 'hostile-attacker')]);
  const errors = [];
  victim.page.on('pageerror', error => errors.push(error.message));
  const stamp = Date.now();
  // 参加者の一覧に、文書の名前として使えない文字列を混ぜた会話。
  await put(`conversations/bad-members-${stamp}`, room([attacker.uid, victim.uid, 'a/b', ''], attacker.uid));
  await put(`conversations/good-${stamp}`, room([attacker.uid, victim.uid], victim.uid, 'direct'));
  await victim.page.reload();
  await victim.page.waitForFunction(() => document.querySelectorAll('.chat-item').length >= 2, null, { timeout: 20000 });
  console.log('PASS malformed member ids do not stop the chat list.');

  // 暗号は正しいが、中身の型がでたらめな本文。
  const bodies = [
    { t: 'text', b: { nested: true } }, { t: 'text', b: 12 }, { t: 'image', id: 5, k: {}, th: { a: 1 }, w: 'x' },
    { t: 'text', b: 'ok', r: { id: {}, name: { x: 1 }, excerpt: ['a'] } }, { t: 'call', o: {}, sec: 'x' }, { t: 'sticker', s: { a: 1 } }, { t: 'sticker', s: 'a/b' },
  ];
  await attacker.page.evaluate(async ({ id, members, bodies }) => {
    const { fs, db, engine, owner } = window;
    for (const body of [...bodies.map(b => JSON.stringify(b)), JSON.stringify({ t: 'text', b: 'last-normal' })])
      await fs.addDoc(fs.collection(db, 'conversations', id, 'messages'), {
        senderId: owner, kind: 'enc', ciphertext: await engine.encrypt(id, members, body), sentAt: fs.serverTimestamp(), reactions: {},
      });
  }, { id: `good-${stamp}`, members: [attacker.uid, victim.uid], bodies });
  await victim.page.locator('.chat-item').nth(1).click().catch(() => {});
  if (!(await victim.page.locator('.composer').count())) await victim.page.locator('.chat-item').first().click();
  await victim.page.locator('.chat-item').filter({ hasNotText: '細工' }).first().click();
  await victim.page.getByText('last-normal').last().waitFor({ timeout: 25000 });
  await victim.page.reload();
  await victim.page.waitForFunction(() => document.querySelectorAll('.chat-item').length >= 2, null, { timeout: 20000 });
  assert.deepEqual(errors, [], '画面のエラーを出さない');
  console.log('PASS malformed envelopes render as plain rows and never blank the app.');

  // 参加者の1人が自分の公開鍵やワンタイム鍵を壊しても、グループのほかの人には届く。
  const [sender, friend, badList, badKeys] = await Promise.all(['sender', 'friend', 'bad-list', 'bad-keys'].map(label => engineDevice(browser, `hostile-${label}`)));
  await badList.page.evaluate(async () => {
    const { fs, db, owner, engine } = window, ref = fs.doc(db, 'users', owner, 'cryptoDevices', engine.device);
    const { json } = (await fs.getDoc(ref)).data();
    // Rules の形の検査は通るが、JSON としては読めない。
    await fs.updateDoc(ref, { json: json.replace(',"user_id"', ',"unsigned":{bad},"user_id"') });
  });
  await badKeys.page.evaluate(async () => {
    const { fs, db, owner, engine } = window, ref = fs.doc(db, 'users', owner, 'cryptoDevices', engine.device);
    const keys = fs.collection(ref, 'oneTimeKeys');
    for (const row of (await fs.getDocs(keys)).docs) await fs.deleteDoc(row.ref);
    await fs.setDoc(fs.doc(keys, 'signed_curve25519:AAAAAQ'), { json: '{' });
    await fs.setDoc(fs.doc(keys, 'nonsense'), { json: '{"key":"x"}' });
    await fs.updateDoc(ref, { fallback: '{"nonsense":5}' });
  });
  const group = `broken-${stamp}`, members = [sender, friend, badList, badKeys].map(one => one.uid);
  for (const text of ['一通目', '二通目']) {
    const sealed = await sender.page.evaluate(({ group, members, text }) => window.engine.encrypt(group, members, text), { group, members, text });
    await friend.page.evaluate(() => window.engine.receive());
    assert.equal(await friend.page.evaluate(({ group, sender, sealed }) => window.engine.decrypt(group, sender, sealed), { group, sender: sender.uid, sealed }), text);
  }
  console.log('PASS one member with broken keys does not stop the group.');
} finally { clearTimeout(timer); await browser.close(); }
