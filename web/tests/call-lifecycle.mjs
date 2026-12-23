import { browserExecutable } from './browser.mjs';
// 手元の作り物の情報だけを使う。本物の会話・マイク・相手は使わない。
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const base = 'http://127.0.0.1:5173/app/';
const firebase = await (await fetch(base + 'src/firebase.ts')).text();
const calls = await (await fetch(base + 'src/Calls.tsx')).text();
const authPath = firebase.match(/"([^"\n]*firebase_auth\.js[^"\n]*)"/)[1];
const firestorePath = firebase.match(/"([^"\n]*firebase_firestore\.js[^"\n]*)"/)[1];
const reactPath = calls.match(/"([^"\n]*\/react\.js[^"\n]*)"/)[1];
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
async function metadata(path, fields) {
  const value = v => typeof v === 'string' ? { stringValue: v } : v;
  const response = await fetch(`http://127.0.0.1:8080/v1/projects/echo-cfe37/databases/(default)/documents/${path}`, {
    method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, value(v)])) }),
  });
  assert.equal(response.ok, true);
}
try {
  const page = await browser.newPage();
  await page.route('**/src/main.tsx', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.route('**/ice.php', r => r.fulfill({ json: { iceServers: [] } }));
  await page.route('**/push.php', r => r.fulfill({ json: { ok: true } }));
  await page.goto(base);
  const { uid, chat } = await page.evaluate(async ({ authPath, firestorePath, reactPath }) => {
    const { auth, db } = await import('/app/src/firebase.ts');
    if (!auth.emulatorConfig) throw Error('Local emulator required');
    const sdk = await import(authPath), fs = await import(firestorePath);
    const uid = (await (await import('/app/tests/verifiedDevice.mjs')).asVerifiedDevice(auth, sdk.signInWithCredential(auth, sdk.GoogleAuthProvider.credential(JSON.stringify({ sub: crypto.randomUUID(), email: `${crypto.randomUUID()}@example.test`, email_verified: true }))))).user.uid;
    const chat = { id: `synthetic-calls-${Date.now()}`, members: [uid, 'synthetic-peer'], type: 'direct', accepted: [uid] };
    const reactModule = await import(reactPath), React = reactModule.default ?? reactModule;
    const domModule = await import('/app/node_modules/.vite/deps/react-dom_client.js');
    const { createRoot } = domModule.default ?? domModule;
    const { Calls } = await import('/app/src/Calls.tsx');
    window.fs = fs; window.db = db; window.chat = chat; window.uid = uid;
    window.mediaRequests = 0; window.mediaQueue = []; window.stopped = 0; window.peers = []; window.errors = [];
    navigator.mediaDevices.getUserMedia = () => {
      window.mediaRequests++;
      return new Promise(resolve => window.mediaQueue.push(() => {
        const canvas = document.createElement('canvas'); canvas.width = 4; canvas.height = 4;
        const media = canvas.captureStream();
        for (const track of media.getTracks()) { const stop = track.stop.bind(track); track.stop = () => { window.stopped++; stop(); }; }
        resolve(media);
      }));
    };
    window.RTCPeerConnection = class {
      signalingState = 'stable'; connectionState = 'new'; remoteDescription = null;
      constructor() { window.peers.push(this); }
      addTrack() {} close() { this.signalingState = 'closed'; }
      addTransceiver(track) { return { currentDirection: 'sendrecv', sender: { track: typeof track === 'string' ? null : track, replaceTrack: async () => {} }, receiver: { track: { kind: 'video' } } }; }
      async createOffer() { return { type: 'offer', sdp: 'synthetic-signal' }; }
      async createAnswer() { return { type: 'answer', sdp: 'synthetic-signal' }; }
      async setLocalDescription() {} async setRemoteDescription(value) { this.remoteDescription = value; }
      async addIceCandidate() {}
    };
    const engine = { encrypt: async () => 'synthetic-sealed-signal', decrypt: async () => null, receive: async () => {} };
    const root = createRoot(document.getElementById('root'));
    window.renderCalls = current => root.render(React.createElement(Calls, { uid, chats: [chat], current, engine, onError: value => window.errors.push(value) }));
    window.renderCalls(chat);
    return { uid, chat: chat.id };
  }, { authPath, firestorePath, reactPath });
  await metadata(`conversations/${chat}`, { type: 'direct', memberIds: { arrayValue: { values: [uid, 'synthetic-peer'].map(stringValue => ({ stringValue })) } }, acceptedBy: { arrayValue: { values: [{ stringValue: uid }] } } });
  const callPath = id => `conversations/${chat}/calls/${id}`;
  const ringing = (kind = 'audio') => ({ callerId: 'synthetic-peer', kind, state: 'ringing', startedAt: { timestampValue: new Date().toISOString() } });
  await metadata(callPath('voice'), ringing());
  await page.getByRole('button', { name: '応答', exact: true }).waitFor();
  await page.evaluate(() => window.renderCalls(null));
  await page.getByRole('button', { name: '応答', exact: true }).waitFor();
  console.log('PASS: incoming call remains visible after leaving the current conversation.');
  await page.getByRole('button', { name: '応答', exact: true }).evaluate(button => { for (let i = 0; i < 8; i++) button.click(); });
  await page.waitForFunction(() => window.mediaRequests === 1);
  assert.equal(await page.getByRole('button', { name: '応答', exact: true }).count(), 0);
  console.log('PASS: repeated answer taps start one preparation and immediately show Connecting.');
  // マイク・カメラの許可を待っている間に相手が切り、続けて新しいビデオ通話が来る。
  await metadata(callPath('video'), ringing('video'));
  await page.getByRole('heading', { name: '音声通話', exact: true }).waitFor();
  await metadata(callPath('voice'), { ...ringing(), state: 'ended', endReason: 'hangup' });
  await page.getByRole('heading', { name: 'ビデオ通話', exact: true }).waitFor();
  await page.getByRole('button', { name: '応答', exact: true }).waitFor();
  await page.evaluate(() => window.mediaQueue.shift()());
  await page.waitForFunction(() => window.stopped >= 1);
  assert.equal(await page.evaluate(() => window.peers.length), 0);
  console.log('PASS: ended voice preparation releases late media and cannot overwrite the next video call.');
  await page.getByRole('button', { name: '応答', exact: true }).click();
  await page.waitForFunction(() => window.mediaRequests === 2);
  await page.evaluate(() => window.mediaQueue.shift()());
  await page.waitForFunction(() => window.peers.length === 1);
  await page.evaluate(() => { const pc = window.peers[0]; pc.connectionState = 'connected'; pc.onconnectionstatechange(); });
  await page.getByRole('status').filter({ hasText: '通話中' }).waitFor();
  await page.getByRole('button', { name: '通話を終了', exact: true }).click();
  await page.getByRole('dialog', { name: '通話', exact: true }).waitFor({ state: 'hidden' });
  await metadata(callPath('third'), ringing());
  await page.getByRole('heading', { name: '音声通話', exact: true }).waitFor();
  await page.evaluate(() => { const pc = window.peers[0]; pc.connectionState = 'failed'; pc.onconnectionstatechange(); });
  await page.getByRole('button', { name: '応答', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.errors.length), 0);
  console.log('PASS: a closed video peer callback cannot end a subsequent voice call.');
  // Android の応答と同じトランザクション。サーバー側で終わった通話には出られない。
  const refused = await page.evaluate(async id => {
    const fs = window.fs, ref = fs.doc(window.db, 'conversations', window.chat.id, 'calls', id);
    try { await fs.runTransaction(window.db, async tx => { const item = await tx.get(ref); if (item.data().state !== 'ringing') throw Error('ended'); tx.update(ref, { state: 'connecting', answeredBy: window.uid }); }); return false; }
    catch { return true; }
  }, 'voice');
  assert.equal(refused, true);
  console.log('PASS: a late answer transaction refuses a server-ended call.');
} finally { await browser.close(); }
