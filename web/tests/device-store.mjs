import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// 実SDKで、端末IDの片側消去と複数タブの同時起動を確認する。履歴は合成データのみ。
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const base = 'http://127.0.0.1:5173/app/';
  await page.goto(base + 'icon.svg');
  const saved = await page.evaluate(async () => {
    const source = await (await fetch('/app/src/firebase.ts')).text();
    const f = await import('/app/src/firebase.ts');
    const auth = await import(source.match(/from\s+"([^"]*firebase_auth[^"]*)"/)[1]);
    await auth.createUserWithEmailAndPassword(f.auth, `device-store-${Date.now()}@example.test`, 'Synthetic123!');
    const owner = f.auth.currentUser.uid;
    await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:update?key=emulator', {
      method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer owner'},
      body: JSON.stringify({localId: owner, emailVerified: true}),
    });
    await f.auth.currentUser.reload(); await f.auth.currentUser.getIdToken(true);
    window.WebCrypto = (await import('/app/src/crypto.ts')).WebCrypto;
    window.engine = await window.WebCrypto.open(owner);
    await window.engine.ensureTrusted();
    const identity = window.engine.machine.identityKeys.curve25519.toBase64();
    const cipher = await window.engine.encrypt('synthetic-device-store', [owner], 'synthetic durable history');
    await window.engine.close();
    localStorage.clear();
    window.engine = await window.WebCrypto.open(owner);
    const recovered = window.engine.machine.identityKeys.curve25519.toBase64();
    const plain = await window.engine.decrypt('synthetic-device-store', owner, cipher);
    return {owner, identity, recovered, plain};
  });
  assert.equal(saved.identity, saved.recovered);
  assert.equal(saved.plain, 'synthetic durable history');
  const second = await context.newPage();
  await second.goto(base + 'icon.svg');
  // 別のタブが使っている間は待ち、待っていることを知らせる。空いたら、開き直さなくても続きから開く。
  await second.evaluate(async owner => {
    window.WebCrypto = (await import('/app/src/crypto.ts')).WebCrypto;
    window.busy = false; window.opened = window.WebCrypto.open(owner, () => { window.busy = true; });
  }, saved.owner);
  await second.waitForFunction(() => window.busy, null, { timeout: 10000 });
  await page.evaluate(() => window.engine.close());
  const reopened = await second.evaluate(async () => {
    window.engine = await window.opened;
    const identity = window.engine.machine.identityKeys.curve25519.toBase64();
    await window.engine.close();
    return identity;
  });
  assert.equal(reopened, saved.identity);
  console.log('PASS: localStorage loss preserves real SDK identity/history; a second tab waits and continues once the first closes.');
} finally { await browser.close(); }
