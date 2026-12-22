// しばらく開かなかった端末の受信箱。たまった会話の鍵を、届いた順に全部取り込めること。
// 順番が崩れると、暗号の部品は40通より多くの飛びを覚えられず、鍵を永久に失う。
import { browserExecutable } from './browser.mjs';
import { admin, engineDevice, store, str } from './accounts.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const ROOMS = 70, JUNK = 620;
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const timer = setTimeout(() => { console.error('mailbox test timeout'); void browser.close(); }, 170000);
try {
  const [reader, writer] = await Promise.all([engineDevice(browser, 'mail-reader'), engineDevice(browser, 'mail-writer')]);
  const sealed = await writer.page.evaluate(async ({ members, rooms }) => {
    const out = [];
    for (let i = 0; i < rooms; i++) out.push(await window.engine.encrypt(`mail-room-${i}`, members, `body-${i}`));
    return out;
  }, { members: [writer.uid, reader.uid], rooms: ROOMS });
  const readable = () => reader.page.evaluate(async ({ sealed, sender }) => {
    await window.engine.receive();
    let count = 0;
    for (const [i, cipher] of sealed.entries())
      if (await window.engine.decrypt(`mail-room-${i}`, sender, cipher) === `body-${i}`) count++;
    return count;
  }, { sealed, sender: writer.uid });
  const opened = await readable();
  console.log(`opened ${opened}/${ROOMS}`);
  assert.equal(opened, ROOMS, 'たまった鍵を1つも失わない');
  console.log('PASS every room key that piled up while the device was away is still usable.');

  // 読めない封筒で受信箱を埋められても、新しい鍵が届くこと。
  for (let start = 0; start < JUNK; start += 200) {
    const writes = Array.from({ length: Math.min(200, JUNK - start) }, (_, i) => ({ update: {
      name: `projects/echo-cfe37/databases/(default)/documents/users/${reader.uid}/toDevice/0-junk-${start + i}`,
      fields: { senderId: str('someone'), recipientDeviceId: str(reader.device), eventType: str('m.room.encrypted'), body: str('{"junk":true}'), createdAt: { timestampValue: new Date(Date.now() - 86400000).toISOString() } },
    } }));
    const reply = await fetch(`${store}:commit`, { method: 'POST', headers: admin, body: JSON.stringify({ writes }) });
    assert.ok(reply.ok, await reply.clone().text());
  }
  const late = await writer.page.evaluate(members => window.engine.encrypt('mail-room-late', members, 'after-junk'), [writer.uid, reader.uid]);
  const text = await reader.page.evaluate(async ({ late, sender }) => {
    for (let i = 0; i < 10; i++) {
      await window.engine.receive();
      const plain = await window.engine.decrypt('mail-room-late', sender, late);
      if (plain) return plain;
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    return null;
  }, { late, sender: writer.uid });
  assert.equal(text, 'after-junk', '読めない封筒が並んでいても、新しい鍵を取り込む');
  await reader.page.evaluate(async () => { await window.engine.receive(); await new Promise(resolve => setTimeout(resolve, 1500)); });
  const left = (await (await fetch(`${store}/users/${reader.uid}/toDevice?pageSize=300`, { headers: admin })).json()).documents || [];
  assert.equal(left.filter(row => row.name.includes('0-junk-')).length, 0, '読めない封筒は片付ける');
  console.log('PASS a mailbox stuffed with unreadable envelopes still delivers new keys and is cleaned up.');
} finally { clearTimeout(timer); await browser.close(); }
