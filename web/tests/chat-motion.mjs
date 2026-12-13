import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/src/main.tsx', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
  await page.goto('http://127.0.0.1:5173/rinowa/app/');
  await page.evaluate(() => import('/rinowa/app/tests/motion-fixture.tsx'));
  await page.evaluate(() => {
    window.fixtureArrivals = 0;
    document.addEventListener('animationstart', event => {
      if (event.animationName === 'message-in' && event.target.classList.contains('message-row')) window.fixtureArrivals++;
    });
  });
  await page.getByText('Synthetic swipe specimen', { exact: true }).waitFor();
  const cdp = await context.newCDPSession(page);
  const target = page.locator('.reply-swipe').first(), content = target.locator('.message-content');
  const touch = async (type, x, y) => { await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] }); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); };
  const xOffset = () => content.evaluate(el => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41);
  async function startGesture() {
    const box = await target.boundingBox();
    const origin = { x: box.x + 12, y: box.y + box.height / 2 };
    await touch('touchStart', origin.x, origin.y); return origin;
  }
  let origin = await startGesture();
  for (const distance of [30, 50, 80, 180]) {
    await touch('touchMove', origin.x + distance, origin.y);
    const raw = distance - 10, expected = raw <= 72 ? raw : 72 + 32 * (1 - 1 / (1 + (raw - 72) / 32));
    const actual = await xOffset();
    assert.ok(Math.abs(actual - Math.round(expected)) <= 1, `Bubble follows the finger: ${JSON.stringify({ distance, expected, actual })}`);
  }
  assert.equal(await target.locator('.reply-affordance').evaluate(el => +getComputedStyle(el).opacity), 1);
  await touch('touchEnd');
  await page.getByRole('status', { name: 'Replies' }).or(page.locator('output')).filter({ hasText: '1' }).waitFor();
  await page.waitForFunction(() => Math.abs(new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.message-content')).transform).m41) < .01);
  assert.equal(await page.locator('.message-actions').count(), 0, 'Swipe completion does not also tap the bubble');
  // 戻しの境目より下まで戻すと、返信をやめる。
  origin = await startGesture();
  await touch('touchMove', origin.x + 100, origin.y);
  await touch('touchMove', origin.x + 45, origin.y);
  await touch('touchEnd');
  assert.equal(await page.locator('output').textContent(), '1');
  await page.waitForFunction(() => Math.abs(new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.message-content')).transform).m41) < .01);
  // 縦の動きはスクロールのまま。やめたときは返信しない。
  origin = await startGesture(); await touch('touchMove', origin.x + 3, origin.y + 60); await touch('touchEnd');
  assert.equal(await page.locator('output').textContent(), '1');
  origin = await startGesture(); await touch('touchMove', origin.x + 100, origin.y); await touch('touchCancel');
  assert.equal(await page.locator('output').textContent(), '1');
  await page.waitForFunction(() => Math.abs(new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.message-content')).transform).m41) < .01);
  // 送信ボタンの大きさ（待機・押下・離したとき）は Android と同じ。
  const button = page.getByRole('button', { name: '送信', exact: true });
  await page.waitForFunction(() => Math.abs(new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.rinowa-send')).transform).a - .82) < .01);
  await page.getByRole('textbox', { name: 'Fixture draft' }).fill('Synthetic sent message');
  await page.waitForFunction(() => Math.abs(new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.rinowa-send')).transform).a - 1) < .01);
  const box = await button.boundingBox();
  await touch('touchStart', box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.rinowa-send')).transform).a > 1.06);
  await touch('touchEnd');
  await page.getByText('Synthetic sent message', { exact: true }).waitFor();
  const sent = page.locator('.message-row').filter({ hasText:'Synthetic sent message' });
  const spec = await sent.evaluate(el => { const css = getComputedStyle(el); return { duration: css.animationDuration, easing: css.animationTimingFunction }; });
  assert.equal(spec.duration, '0.16s'); assert.equal(spec.easing, 'cubic-bezier(0.2, 0, 0, 1)');
  await page.evaluate(() => window.receiveFixture());
  await page.getByText('Synthetic received message', { exact: true }).waitFor();
  await page.waitForFunction(() => window.fixtureArrivals === 2);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('textbox', { name: 'Fixture draft' }).fill('Reduced motion');
  await page.waitForFunction(() => new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.rinowa-send')).transform).a === 1);
  assert.equal(await button.evaluate(el => new DOMMatrixReadOnly(getComputedStyle(el).transform).a), 1);
  assert.equal(await sent.evaluate(el => getComputedStyle(el).animationName), 'none');
  assert.deepEqual(errors, []);
  console.log('PASS touch reply tracks the finger with resistance/threshold/hysteresis, cancellation and vertical scroll, spring return, no accidental tap, Android send press/ready motion, identical incoming/outgoing arrival and reduced-motion support.');
} finally { await browser.close(); }
