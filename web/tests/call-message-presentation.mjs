import { testOutput } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { mkdir } from 'node:fs/promises';
const output = testOutput(import.meta.url);
await mkdir(output, {recursive:true});
const browser = await chromium.launch({executablePath:browserExecutable(),headless:true});
try {
  for (const width of [390, 1280]) for (const theme of ['light','dark']) {
    const page = await browser.newPage({ viewport:{width,height:844} });
    await page.route('**/src/main.tsx', route => route.fulfill({contentType:'application/javascript',body:''}));
    await page.route('**/firestore.googleapis.com/**', route => route.abort());
    await page.goto('http://127.0.0.1:5173/rinowa/app/');
    await page.evaluate(async theme => {document.documentElement.dataset.theme=theme; await import('/rinowa/app/tests/call-message-fixture.tsx');}, theme);
    await page.getByText('応答なし',{exact:true}).waitFor();
    assert.equal(await page.locator('.message-row').first().locator('.message-time').innerText(),'既読\n12:34');
    assert.equal(await page.locator('.call-bubble').count(),2);
    const call = page.locator('.call-bubble').first();
    const style = await call.evaluate(el => { const css=getComputedStyle(el); return {top:parseFloat(css.borderTopRightRadius),bottom:parseFloat(css.borderBottomRightRadius),padding:css.padding,color:getComputedStyle(el.firstElementChild).color}; });
    assert.ok(style.top < 20 && style.bottom < 20, 'Call joins the same sender group');
    assert.equal(style.padding,'0px');
    const incoming = await page.locator('.message-row').last().evaluate(el => {
      const avatar=el.querySelector('.message-avatar-slot').getBoundingClientRect(), bubble=el.querySelector('.bubble').getBoundingClientRect();
      return bubble.left >= avatar.right;
    });
    assert.equal(incoming,true,'Incoming call keeps avatar gutter');
    await page.screenshot({path:`${output}/web-${width}-${theme}.png`});
    await page.close();
  }
  console.log('PASS call bubbles share grouping and avatar gutter, preserve preceding text/read metadata, no double padding, mobile/desktop light/dark.');
} finally {await browser.close();}
