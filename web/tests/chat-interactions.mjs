import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath:browserExecutable(), headless:true });
try {
  for (const mobile of [true, false]) {
    const page = await browser.newPage({ viewport:{ width:mobile ? 390 : 1280, height:844 }, isMobile:mobile, hasTouch:mobile });
    await page.route('**/src/main.tsx', route => route.fulfill({ contentType:'application/javascript', body:'' }));
    await page.route(/https:\/\/.*(?:googleapis|firebase).*\//, route => route.abort());
    await page.goto('http://127.0.0.1:5173/rinowa/app/');
    await page.evaluate(() => import('/rinowa/app/tests/chat-interactions-fixture.tsx'));
    const click = async selector => { if (mobile) await page.locator(selector).tap(); else await page.locator(selector).click(); };
    await click('#open-chat');
    await click('#stickers');
    assert.equal(await page.locator('#navigation').innerText(), 'stickers');
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => document.querySelector('#navigation').textContent === 'chat');
    await page.evaluate(() => history.forward());
    await page.waitForFunction(() => document.querySelector('#navigation').textContent === 'stickers');
    await page.evaluate(() => { window.savedStickerClose = window.closeFixtureStickers; });
    await click('#back-chat');
    await page.waitForFunction(() => document.querySelector('#navigation').textContent === 'chat');
    await page.evaluate(() => window.savedStickerClose());
    assert.equal(await page.locator('#navigation').innerText(),'chat','A delayed close cannot leave the chat again');
    await click('#stickers');
    await click('#stickers');
    await page.waitForFunction(() => document.querySelector('#navigation').textContent === 'chat');
    await click('#back-chat');
    await page.waitForFunction(() => document.querySelector('#navigation').textContent === 'home');
    await click('#open-chat');

    // 最初は本文も確定した時刻も無い行でも、それらが届いたら動きを付ける。
    // 受信確認・既読でもう一度動いてはいけない。
    await page.evaluate(() => document.querySelector('#ready').click());
    assert.equal(await page.locator('.message-row.message-arrival').count(), 0);
    await page.evaluate(() => document.querySelector('#eligible').click());
    await page.waitForFunction(() => document.querySelector('.message-row').getAnimations().some(a => a.animationName === 'message-in'));
    const motion = await page.locator('.message-row').evaluate(el => {
      const animation = el.getAnimations()[0], timing = animation.effect.getTiming(), frames = animation.effect.getKeyframes();
      return { duration:timing.duration, easing:frames[0].easing, from:frames[0].transform, opacity:frames[0].opacity };
    });
    assert.equal(motion.duration,160); assert.equal(motion.easing,'cubic-bezier(0.2, 0, 0, 1)');
    assert.equal(motion.from,'translateY(5px)'); assert.equal(motion.opacity,'0');
    await page.waitForFunction(() => !document.querySelector('.message-row').classList.contains('message-arrival'));

    const textarea = page.getByRole('textbox', { name:'メッセージ' });
    for (let index=1; index<=2; index++) {
      await textarea.fill('Fixture'); await textarea.focus();
      await click('.rinowa-send');
      assert.equal(await page.locator('#sent').innerText(), String(index));
      assert.equal(await textarea.evaluate(el => document.activeElement === el), true, 'Send retains input focus/IME target');
      assert.equal(await textarea.inputValue(),'');
    }
    await page.waitForTimeout(220);
    await page.evaluate(() => document.querySelector('#confirmed').click());
    assert.equal(await page.locator('.message-row.message-arrival').count(),0,'ACK/read does not replay arrivals');

    const bubble = page.locator('.message-row:not(.own) .bubble'), bounds=await bubble.boundingBox();
    const x=bounds.x+bounds.width/2, y=bounds.y+bounds.height/2;
    if (mobile) {
      const cdp=await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent',{ type:'touchStart',touchPoints:[{x,y}] });
      await page.waitForTimeout(550);
      // ブラウザの contextmenu は、長押しの判定より前にも後にも来うる。
      await bubble.dispatchEvent('contextmenu');
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      assert.equal(await page.locator('.message-actions').count(),1,'Hold/contextmenu/release leaves actions open');
      await page.getByRole('button',{name:'返信',exact:true}).tap();
      assert.equal(await page.locator('#replies').innerText(),'1');
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+40}]});
      await page.waitForTimeout(550);
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      assert.equal(await page.locator('.message-actions').count(),0,'Scrolling cancels hold');
      // 動かない外枠の上でも、返信のドラッグは指に付いてくる。
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:bounds.x+10,y}]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:bounds.x+115,y}]});
      assert.ok(await page.locator('.message-content').first().evaluate(el => new DOMMatrix(getComputedStyle(el).transform).m41) > 72);
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      assert.equal(await page.locator('#replies').innerText(),'2');
    } else {
      await page.mouse.move(x,y); await page.mouse.down(); await page.waitForTimeout(550);
      await bubble.dispatchEvent('contextmenu'); await page.mouse.up();
      assert.equal(await page.locator('.message-actions').count(),1,'Mouse hold also works');
    }
    await page.emulateMedia({reducedMotion:'reduce'});
    await textarea.fill('Fixture'); await click('.rinowa-send');
    assert.equal(await page.locator('.message-row').first().evaluate(el => getComputedStyle(el).animationName),'none');
    await page.close();
  }
  console.log('PASS mobile/desktop: send retains focus; hold/contextmenu survives release; scroll cancels; swipe reply; sticker back/forward/app back; late-body arrival 160ms/5px/easing; no replay on ACK/read; reduced motion.');
} finally { await browser.close(); }
