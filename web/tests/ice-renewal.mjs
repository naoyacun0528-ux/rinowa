import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const page = await browser.newPage();
  await page.route('**/src/main.tsx', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
  await page.goto('http://127.0.0.1:5173/rinowa/app/');
  await page.evaluate(async () => {
    const { iceLease, renewIceDuringCall } = await import('/rinowa/app/src/iceLease.ts');
    const { CallCandidates } = await import('/rinowa/app/src/callCandidates.ts');
    let now = 0, nextId = 0; const timers = new Map();
    Date.now = () => now;
    window.setTimeout = (callback, delay) => { const id = ++nextId; timers.set(id, { callback, at: now + delay }); return id; };
    window.clearTimeout = id => timers.delete(id);
    const check = (value, label) => { if (!value) throw Error(label); };
    let applied = 0;
    const peer = { remoteDescription: { sdp: 'a=ice-ufrag:old\r\n' }, addIceCandidate: async () => { applied++; } };
    const candidates = new CallCandidates(); candidates.add('future', { candidate: 'candidate:synthetic ufrag new' });
    await candidates.apply(peer); check(applied === 0 && candidates.has('future'), 'Future generation must wait without duplicate decryption');
    peer.remoteDescription.sdp = 'a=ice-ufrag:new\r\n'; await candidates.apply(peer); await candidates.apply(peer);
    check(applied === 1, 'Future candidate applied exactly once after SDP');
    async function advance(ms) {
      now += ms;
      for (let i = 0; i < 30; i++) {
        const due = [...timers].filter(([, t]) => t.at <= now);
        due.forEach(([id, t]) => { timers.delete(id); t.callback(); });
        await Promise.resolve();
      }
    }
    const grant = () => iceLease({ iceServers: [{ urls: 'turn:synthetic.invalid', username: 'fixture', credential: 'fixture' }], expiresIn: 3600 });
    const initial = grant(); check(initial.refreshAt === 3480000 && initial.expiresAt === 3600000, 'Expiry/margin');
    let loads = 0, prepares = 0, sends = 0, configurations = 0;
    const pc = { signalingState: 'stable', getConfiguration: () => ({}), setConfiguration: () => { configurations++; } };
    const stop = renewIceDuringCall(pc, initial, async () => { loads++; if (loads === 1) throw Error('Temporary outage'); return grant(); }, true, async () => {
      prepares++;
      return async () => { pc.signalingState = 'have-local-offer'; sends++; if (sends === 1) throw Error('Signaling write outage'); };
    });
    await advance(3479000); check(loads === 0, 'Premature renewal');
    await advance(1000); check(loads === 1 && prepares === 0, 'Fetch failure handling');
    await advance(15000); check(configurations === 1 && prepares === 1 && sends === 1, 'Prepare/send');
    await advance(15000); check(prepares === 1 && sends === 2 && loads === 2, 'Same offer retry after local description');
    stop(); check(timers.size === 0, 'Hangup cancels renewal');
    pc.signalingState = 'have-remote-offer'; loads = 0; prepares = 0;
    const receiverStop = renewIceDuringCall(pc, grant(), async () => { loads++; return grant(); }, false, async () => { prepares++; return async () => {}; });
    await advance(3480000); check(loads === 1 && prepares === 0, 'Receiver must not initiate offers'); receiverStop();
    pc.signalingState = 'have-local-offer'; loads = 0;
    const busyStop = renewIceDuringCall(pc, grant(), async () => { loads++; return grant(); }, true, async () => { prepares++; return async () => {}; });
    await advance(3480000); check(loads === 1 && prepares === 0, 'Wait for stable signaling');
    pc.signalingState = 'stable'; await advance(5000); check(prepares === 1 && loads === 1, 'Deferred restart'); busyStop();
    const closedStop = renewIceDuringCall(pc, grant(), async () => { throw Error('Must not fetch after close'); }, false, async () => async () => {});
    pc.signalingState = 'closed'; await advance(3600000); closedStop(); check(timers.size === 0, 'Closed connection cleanup');
  });
  console.log('PASS ICE lease: real expiry, early renewal, outage retry, same offer resend, stable signaling, receiver never offers and hangup cleanup.');
} finally { await browser.close(); }
