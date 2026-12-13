import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const base = 'http://127.0.0.1:5173/rinowa/app/';
const src = await (await fetch(base + 'src/firebase.ts')).text();
const authPath = src.match(/"([^"\n]*firebase_auth\.js[^"\n]*)"/)[1];
const firestorePath = src.match(/"([^"\n]*firebase_firestore\.js[^"\n]*)"/)[1];
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const page = await browser.newPage();
  await page.route('**/src/main.tsx', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto(base);
  await page.evaluate(async authPath => {
    const { auth } = await import('/rinowa/app/src/firebase.ts');
    if (!auth.emulatorConfig) throw Error('Local emulator required');
    const sdk = await import(authPath);
    window.user = (await sdk.createUserWithEmailAndPassword(auth, `synthetic-verify-${Date.now()}@example.test`, 'Testmail!123')).user;
    window.uid = window.user.uid;
    localStorage.setItem('rinowa-setup-step:' + window.uid, 'done');
    const original = window.user.getIdToken.bind(window.user);
    window.tokenGate = new Promise(resolve => window.releaseToken = resolve);
    window.user.getIdToken = async force => {
      if (force && window.holdToken) { window.tokenHeld = true; await window.tokenGate; }
      return original(force);
    };
    window.holdToken = true;
  }, authPath);
  await page.unroute('**/src/main.tsx');
  await page.evaluate(() => import('/rinowa/app/src/main.tsx?verificationFixture=' + Date.now()));
  await page.getByRole('heading', { name: 'メールをご確認ください', exact: true }).waitFor();
  const uid = await page.evaluate(() => window.uid);
  const response = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:update?key=synthetic', {
    method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ localId: uid, emailVerified: true }),
  });
  assert.equal(response.ok, true);
  await page.waitForFunction(() => window.tokenHeld === true, {}, { timeout: 15000 });
  await page.waitForTimeout(1800);
  const state = await page.evaluate(async () => ({
    profileVerified: window.user.emailVerified,
    tokenVerified: (await window.user.getIdTokenResult()).claims.email_verified === true,
    conversationError: document.body.innerText.includes('会話一覧:') && document.body.innerText.includes('permissions'),
    protectedAppVisible: !!document.querySelector('.app-shell'),
    verifyVisible: document.body.innerText.includes('メールをご確認ください'),
  }));
  if (process.env.REPRO === '1') console.log('REPRO stale verification token:', state);
  else {
    assert.equal(state.profileVerified, true);
    assert.equal(state.tokenVerified, false);
    assert.equal(state.protectedAppVisible, false);
    assert.equal(state.verifyVisible, true);
    assert.equal(state.conversationError, false);
    assert.equal(await page.getByRole('button', { name: '確認が済んだので続ける' }).count(), 0);
    console.log('PASS: verified profile with old unverified token cannot start protected app; confirmation button absent.');
  }
  await page.evaluate(() => { window.holdToken = false; window.releaseToken(); });
  await page.locator('.app-shell').waitFor({ timeout: 20000 });
  if (process.env.REPRO !== '1') {
    assert.equal(await page.getByRole('alert').count(), 0);
    const authorized = await page.evaluate(async firestorePath => {
      const { db } = await import('/rinowa/app/src/firebase.ts');
      const fs = await import(firestorePath);
      return (await fs.getDocsFromServer(fs.query(fs.collection(db, 'conversations'), fs.where('memberIds', 'array-contains', window.uid), fs.orderBy('lastMessageAt', 'desc')))).empty;
    }, firestorePath);
    assert.equal(authorized, true);
    console.log('PASS: token refresh automatically opens first account home without manual continue or permissions error.');
    for (const separateTab of [false, true]) {
      const context = await browser.newContext();
      const registration = await context.newPage();
      await registration.goto(base);
      await registration.getByRole('button', { name: '新しくアカウントを作る', exact: true }).click();
      const email = `synthetic-signup-${Date.now()}@example.test`;
      await registration.getByLabel('メールアドレス', { exact: true }).fill(email);
      await registration.getByLabel('パスワード', { exact: true }).fill('Testmail!123');
      await registration.getByLabel('パスワード（確認）', { exact: true }).fill('Testmail!123');
      await registration.getByRole('button', { name: '確認メールを送って登録する', exact: true }).click();
      await registration.getByRole('heading', { name: 'メールをご確認ください', exact: true }).waitFor();
      assert.equal(await registration.getByRole('button', { name: /確認.*続ける/ }).count(), 0);
      await registration.evaluate(async () => {
        const { auth } = await import('/rinowa/app/src/firebase.ts');
        localStorage.setItem('rinowa-setup-step:' + auth.currentUser.uid, 'done');
      });
      let code;
      for (let attempt = 0; attempt < 20 && !code; attempt++) {
        const records = await (await fetch('http://127.0.0.1:9099/emulator/v1/projects/echo-cfe37/oobCodes')).json();
        code = records.oobCodes?.find(record => record.email === email && record.requestType === 'VERIFY_EMAIL')?.oobCode;
        if (!code) await registration.waitForTimeout(100);
      }
      assert.ok(code, 'Local fixture verification link generated');
      const confirmation = separateTab ? await context.newPage() : registration;
      await confirmation.goto(base + '?mode=verifyEmail&oobCode=' + encodeURIComponent(code));
      await confirmation.locator('.app-shell').waitFor({ timeout: 20000 });
      assert.equal(await confirmation.getByRole('alert').count(), 0);
      assert.equal(new URL(confirmation.url()).searchParams.has('oobCode'), false);
      if (separateTab) {
        await registration.bringToFront();
        await registration.locator('.app-shell').waitFor({ timeout: 20000 });
        assert.equal(await registration.getByRole('alert').count(), 0);
      }
      console.log(`PASS: actual email/password registration and ${separateTab ? 'another-tab' : 'same-tab'} confirmation link automatically open Rinowa; original tab needs no continue button.`);
      await context.close();
    }
  }
} finally { await browser.close(); }
