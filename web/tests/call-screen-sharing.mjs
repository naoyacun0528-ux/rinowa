import { browserExecutable } from './browser.mjs';
// 手元だけの作り物の接続。本物のカメラ・マイク・アカウント・画面の中身は使わない。
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const page = await browser.newPage();
  await page.route('**/src/main.tsx', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
  await page.goto('http://127.0.0.1:5173/rinowa/app/');
  const result = await page.evaluate(async () => {
    const { ScreenShareLane, addCallVideoLane } = await import('/rinowa/app/src/callVideo.ts');
    const context = new AudioContext(), audio = context.createMediaStreamDestination().stream;
    const pc = new RTCPeerConnection({ iceServers: [] }), receiver = new RTCPeerConnection({ iceServers: [] });
    const pending = [[], []];
    pc.onicecandidate = event => { if (event.candidate) { if (receiver.remoteDescription) void receiver.addIceCandidate(event.candidate); else pending[0].push(event.candidate); } };
    receiver.onicecandidate = event => { if (event.candidate) { if (pc.remoteDescription) void pc.addIceCandidate(event.candidate); else pending[1].push(event.candidate); } };
    const remote = document.createElement('video'); remote.muted = true; remote.autoplay = true; remote.playsInline = true; document.body.append(remote);
    const received = new MediaStream(); receiver.ontrack = event => { received.addTrack(event.track); remote.srcObject = received; void remote.play(); };
    const lane = addCallVideoLane(pc, audio); addCallVideoLane(receiver, new MediaStream());
    const wait = async predicate => { const until = Date.now() + 10000; while (!predicate()) { if (Date.now() > until) throw Error('Timed out'); await new Promise(resolve => setTimeout(resolve, 30)); } };
    let frameTimer; const canvases = [], sources = [];
    function source(width, height, color) { const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height; canvas.getContext('2d').fillStyle = color; canvases.push(canvas); const media = canvas.captureStream(15); sources.push(media); return media; }
    frameTimer = setInterval(() => { for (const canvas of canvases) canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height); }, 60);
    const changes = []; const screen = new ScreenShareLane(lane, audio, (sharing) => changes.push(sharing));
    try {
      const offer = await pc.createOffer(); await pc.setLocalDescription(offer); await receiver.setRemoteDescription(offer);
      await Promise.all(pending[0].map(candidate => receiver.addIceCandidate(candidate)));
      const answer = await receiver.createAnswer(); await receiver.setLocalDescription(answer); await pc.setRemoteDescription(answer);
      await Promise.all(pending[1].map(candidate => pc.addIceCandidate(candidate)));
      await wait(() => pc.connectionState === 'connected');
      if (!screen.available || lane.sender.track) throw Error('Audio call did not reserve an empty video sender');
      const shared = source(1280, 720, 'navy'); await screen.start(async () => shared);
      await wait(() => remote.videoWidth > 0 && Math.abs(remote.videoWidth / remote.videoHeight - 16 / 9) < 0.02);
      if (!audio.getAudioTracks()[0].enabled || pc.connectionState !== 'connected') throw Error('Sharing interrupted audio');
      await screen.stop();
      if (lane.sender.track || shared.getVideoTracks()[0].readyState !== 'ended') throw Error('Audio call did not return to audio only');
      const camera = source(640, 480, 'green').getVideoTracks()[0]; audio.addTrack(camera); await lane.sender.replaceTrack(camera);
      await wait(() => remote.videoWidth > 0 && Math.abs(remote.videoWidth / remote.videoHeight - 4 / 3) < 0.02);
      const second = source(1280, 720, 'purple'); await screen.start(async () => second);
      await wait(() => remote.videoWidth > 0 && Math.abs(remote.videoWidth / remote.videoHeight - 16 / 9) < 0.02);
      if (camera.enabled) throw Error('Camera was not paused during sharing');
      const previousUfrag = /a=ice-ufrag:([^\r\n]+)/.exec(pc.localDescription.sdp)[1];
      const restart = await pc.createOffer({ iceRestart: true }); await pc.setLocalDescription(restart);
      if (/a=ice-ufrag:([^\r\n]+)/.exec(restart.sdp)[1] === previousUfrag) throw Error('ICE credentials did not rotate');
      await receiver.setRemoteDescription(restart);
      const renewedAnswer = await receiver.createAnswer(); await receiver.setLocalDescription(renewedAnswer); await pc.setRemoteDescription(renewedAnswer);
      await wait(() => pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed');
      if (lane.sender.track !== second.getVideoTracks()[0] || !screen.sharing || !audio.getAudioTracks()[0].enabled) throw Error('ICE renewal reset active media');
      second.getVideoTracks()[0].dispatchEvent(new Event('ended'));
      await wait(() => lane.sender.track === camera && camera.enabled && !screen.sharing);
      await wait(() => remote.videoWidth > 0 && Math.abs(remote.videoWidth / remote.videoHeight - 4 / 3) < 0.02);
      let cancelled = false;
      try { await screen.start(() => Promise.reject(new DOMException('Cancelled', 'NotAllowedError'))); } catch { cancelled = true; }
      if (!cancelled || lane.sender.track !== camera || !camera.enabled) throw Error('Cancelled consent changed the camera');
      let resolve; const pendingCapture = screen.start(() => new Promise(done => { resolve = done; }));
      screen.dispose(); const late = source(640, 480, 'red'); resolve(late); await pendingCapture;
      if (late.getTracks().some(track => track.readyState !== 'ended')) throw Error('Late consent leaked a capture after hangup');
      return { changes, connected: pc.connectionState, audioEnabled: audio.getAudioTracks()[0].enabled };
    } finally { clearInterval(frameTimer); screen.dispose(); sources.forEach(media => media.getTracks().forEach(track => track.stop())); audio.getTracks().forEach(track => track.stop()); pc.close(); receiver.close(); await context.close(); }
  });
  assert.deepEqual(result.changes, [true, false, true, false]);
  assert.equal(result.connected, 'connected'); assert.equal(result.audioEnabled, true);
  console.log('PASS real local WebRTC: audio-only sharing, camera upgrade, screen replacement, browser stop restores camera, cancelled/late consent, uninterrupted audio.');
  await page.evaluate(async () => {
    let starts = 0, stops = 0, closes = 0;
    window.AudioContext = class {
      state = 'suspended'; currentTime = 0; destination = {};
      resume() { this.state = 'running'; return Promise.resolve(); }
      createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} }; }
      createOscillator() { return { frequency: {}, connect() {}, disconnect() {}, start() { starts++; }, stop() { stops++; } }; }
      close() { closes++; return Promise.resolve(); }
    };
    const { CallRingtone } = await import('/rinowa/app/src/callRingtone.ts');
    const tone = new CallRingtone(); tone.start();
    if (starts) throw Error('Ringtone tried to bypass user activation');
    tone.unlock(); await Promise.resolve();
    if (starts !== 2) throw Error('Incoming call did not ring after activation');
    tone.stop(); const after = stops; tone.dispose();
    if (stops !== after || closes !== 1) throw Error('Ringtone teardown failed');
  });
  console.log('PASS ringtone: gesture activation, incoming tone, immediate stop and audio context cleanup.');
} finally { await browser.close(); }
