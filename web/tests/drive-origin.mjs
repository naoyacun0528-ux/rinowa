import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { readFile } from 'node:fs/promises';
const { clientId } = JSON.parse(await readFile('src/drive-client.json', 'utf8'));
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const page = await browser.newPage();
  await page.goto('https://echo.nextlab.blog/rinowa/app/');
  await page.addScriptTag({ url: 'https://accounts.google.com/gsi/client' });
  await page.evaluate(clientId => {
    const client = google.accounts.oauth2.initTokenClient({ client_id: clientId, scope: 'https://www.googleapis.com/auth/drive.appdata', callback: () => {} });
    const button = document.createElement('button'); button.textContent = 'OAuth origin test';
    button.onclick = () => client.requestAccessToken({ prompt: 'select_account' }); document.body.append(button);
  }, clientId);
  const popupEvent = page.waitForEvent('popup', { timeout: 20000 });
  await page.getByRole('button', { name: 'OAuth origin test', exact: true }).click();
  const popup = await popupEvent;
  await popup.waitForLoadState('domcontentloaded');
  const text = await popup.locator('body').innerText();
  assert.doesNotMatch(text, /origin_mismatch|invalid_client|redirect_uri_mismatch|Access blocked|アクセスをブロック/i);
  assert.match(popup.url(), /accounts\.google\.com/);
  console.log('PASS: public origin opens Google authorization without client/origin mismatch. No account signed in.');
} finally { await browser.close(); }
