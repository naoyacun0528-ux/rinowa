import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath:browserExecutable(), headless:true });
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport:{ width, height:844 } });
    await page.route('**/src/main.tsx', route => route.fulfill({ contentType:'application/javascript', body:'' }));
    await page.route(/https:\/\/.*(?:googleapis|firebase).*\//, route => route.abort());
    await page.goto('http://127.0.0.1:5173/rinowa/app/');
    await page.evaluate(async () => {
      const { default:React } = await import('/rinowa/app/node_modules/.vite/deps/react.js');
      const { default:{ createRoot } } = await import('/rinowa/app/node_modules/.vite/deps/react-dom_client.js');
      const { ChatMessage } = await import('/rinowa/app/src/ChatMessage.tsx');
      await import('/rinowa/app/src/style.css');
      const rows = [false,true].flatMap(outgoing => [false,true].map(grouped => React.createElement(ChatMessage, {
        key:`${outgoing}-${grouped}`, message:{ id:`${outgoing}-${grouped}`, senderId:'', content:{ t:'sticker', s:'st_ok', r:{ n:'Sample', b:'Reply' } } },
        outgoing, grouped, time:'12:34', read:false, showMeta:true, reactionOpen:false,
        onReply:()=>{}, onRetract:()=>{}, onToggleReaction:()=>{}, onReact:()=>{}, onRetry:()=>{},
      })));
      createRoot(document.getElementById('root')).render(React.createElement('div', { className:'messages' }, ...rows));
    });
    await page.waitForFunction(() => document.querySelectorAll('img.sticker').length === 4 && [...document.querySelectorAll('img.sticker')].every(img => img.complete && img.naturalWidth > 0));
    for (const theme of ['light','dark']) {
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
      const styles = await page.locator('.sticker-bubble').evaluateAll(nodes => nodes.map(el => {
        const style = getComputedStyle(el);
        return { background:style.backgroundColor, padding:style.padding, quote:getComputedStyle(el.querySelector('blockquote')).backgroundColor };
      }));
      for (const style of styles) {
        assert.equal(style.background,'rgba(0, 0, 0, 0)',`${width}/${theme}`);
        assert.equal(style.padding,'0px');
        assert.notEqual(style.quote,'rgba(0, 0, 0, 0)','Reply quote remains readable');
      }
      console.log(`PASS ${width}px ${theme}: incoming/outgoing, grouped/ungrouped stickers transparent; reply card retained`);
    }
    await page.close();
  }
} finally { await browser.close(); }
