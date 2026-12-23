// 端末の印の入ったログイン。同じ端末でログインし直しても、証明を更新しても使え、取り消されたらすぐ止まること。
import { browserExecutable } from './browser.mjs';
import { anotherDevice, engineDevice } from './accounts.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
const timer = setTimeout(() => { console.error('device-session timeout'); void browser.close(); }, 60000);
const read = page => page.evaluate(async () => window.fs.getDocsFromServer(window.fs.collection(window.db, 'users', window.owner, 'settings')).then(() => '読める', error => error.code));
const mark = (page, refresh = false) => page.evaluate(async refresh => (await (await import('/app/src/firebase.ts')).auth.currentUser.getIdTokenResult(refresh)).claims.device ?? '', refresh);
try {
  const phone = await engineDevice(browser, 'session-owner');
  assert.equal(await mark(phone.page), phone.device);
  assert.equal(await mark(phone.page, true), phone.device, '証明を更新しても印は残る');
  assert.equal(await read(phone.page), '読める');

  // 同じ端末で、ログアウトしてからパスワードで入り直す。
  await phone.page.evaluate(async email => {
    const source = await (await fetch('/app/src/firebase.ts')).text();
    const sdk = await import(source.match(/from\s+"([^"]*firebase_auth[^"]*)"/)[1]), { auth } = await import('/app/src/firebase.ts');
    await window.engine.close();
    await sdk.signOut(auth);
    await sdk.signInWithEmailAndPassword(auth, email, 'LocalTest123!');
  }, phone.email);
  assert.equal(await mark(phone.page), '', '入り直した証明には、まだ印が無い');
  assert.equal(await read(phone.page), 'permission-denied');
  const state = await phone.page.evaluate(async () => {
    const { WebCrypto } = await import('/app/src/crypto.ts');
    window.engine = await WebCrypto.open(window.owner);
    await window.engine.ensureTrusted();
    return window.engine.trustState;
  });
  assert.equal(state, 'trusted', '確認済みの端末は、コードを入れ直さなくてよい');
  assert.equal(await read(phone.page), '読める');
  console.log('PASS signing in again on a verified device restores access without a new code.');

  const tablet = await anotherDevice(browser, phone.email);
  assert.equal(await read(tablet.page), '読める');
  assert(await phone.page.evaluate(device => window.engine.revokeDevice(device), tablet.device));
  assert.equal(await read(tablet.page), 'permission-denied', '取り消したら、持っている証明でもすぐ止まる');
  assert.equal(await read(phone.page), '読める', 'ほかの端末は止まらない');
  // 断られ続けている間、一覧の「再読み込み」が点滅しない。つなぎ直すたびに保存分が返るが、それは「つながった」ではない。
  const states = await tablet.page.evaluate(async () => {
    const { observeCursorPages } = await import('/app/src/cursorPages.ts'), { fs, db, owner } = window, seen = [];
    const pages = observeCursorPages(fs.query(fs.collection(db, 'conversations'), fs.where('memberIds', 'array-contains', owner)), 'lastMessageAt', () => {}, value => seen.push(value.error), () => {});
    await new Promise(resolve => setTimeout(resolve, 7500));
    pages.close();
    return seen;
  });
  assert(states.includes(true), '断られたことは分かる');
  assert(!states.slice(states.indexOf(true)).includes(false), `一度出た失敗を、つなぎ直しのたびに消さない: ${states}`);
  assert.equal(await tablet.page.evaluate(() => window.engine.renewSession().then(() => '通った', () => '断られた')), '通った', '印はもう付いているので、付け直しはしない');
  console.log('PASS revoking a device cuts off the sign-in it already holds.');
} finally { clearTimeout(timer); await browser.close(); }
