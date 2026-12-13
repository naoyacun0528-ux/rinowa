'use strict';
// Synthetic fixtures for the frozen v1 full-ID cloud profile. No user corpus.
const { encode, makeContext } = require('./yosegi');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const id = 'ABCDEFGHIJKLMNOPQRST', sender = 'ABCDEFGHIJKLMNOPQRSTUVWXYZab', timestamp = 1791400000000;
const contents = [
  ['short', { t: 'text', b: 'おはよう' }],
  ['emoji', { t: 'text', b: 'ありがとう😊👍' }],
  ['long', { t: 'text', b: '合成データの計測用です。'.repeat(100) }],
  ['sticker', { t: 'sticker', s: 'fixture-sticker' }],
  ['reply', { t: 'text', b: '了解しました', r: { id: 'ZYXWVUTSRQPONMLKJIHG', name: 'Fixture', excerpt: '合成メッセージ' } }],
];
const context = makeContext('', [], []);
const fixtures = contents.map(([name, content]) => {
  const message = { id, senderId: sender, timestampMs: timestamp, status: 'Sent',
    ...(content.t === 'text' ? { text: content.b } : { stickerId: content.s }),
    ...(content.r ? { replyTo: { messageId: content.r.id, senderName: content.r.name, excerpt: content.r.excerpt } } : {}),
  };
  return { name, id, sender, timestamp, content, frame: encode([message], context).toString('base64') };
});
writeFileSync(join(__dirname, 'cloud-fixtures.json'), JSON.stringify(fixtures, null, 2) + '\n');
