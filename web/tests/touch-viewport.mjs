import { testOutputURL } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
// 手元の見た目の試験だけ。iOS のキーボードでの拡大は、実機の iPhone でないと確かめられない。
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright-core';
const base = 'http://127.0.0.1:5173/rinowa/app/';
const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
const output = testOutputURL(import.meta.url); await mkdir(output, { recursive: true });
const component = await (await fetch(base + 'src/PhotoEditor.tsx')).text();
const reactPath = component.match(/"([^"\n]*\/react\.js[^"\n]*)"/)[1];
for (const [name, type, options] of [
  ['Chromium', chromium, { executablePath: browserExecutable() }],
  ['WebKit', webkit, {}],
]) {
  const browser = await type.launch({ headless: true, ...options });
  try {
    for (const width of [320, 390, 430, 1024, 1440]) {
      const touch = width !== 1440;
      const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: touch, isMobile: touch });
      const page = await context.newPage(); const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.route('**/src/main.tsx', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
      await page.goto(base);
      await page.evaluate(async reactPath => {
        await import('/rinowa/app/src/style.css');
        const reactModule = await import(reactPath), React = reactModule.default ?? reactModule;
        const domModule = await import('/rinowa/app/node_modules/.vite/deps/react-dom_client.js');
        const { createRoot } = domModule.default ?? domModule;
        const { PhotoEditor } = await import('/rinowa/app/src/PhotoEditor.tsx');
        const { CallNotice } = await import('/rinowa/app/src/CallNotice.tsx');
        const h = React.createElement;
        const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 1200;
        const ctx = canvas.getContext('2d'); ctx.fillStyle = '#8fc3b2'; ctx.fillRect(0, 0, 800, 1200); ctx.fillStyle = '#c55519'; ctx.fillRect(100, 160, 600, 880);
        const file = new File([await new Promise(resolve => canvas.toBlob(resolve))], 'synthetic.png', { type: 'image/png' });
        function Fixture() {
          const [photo, setPhoto] = React.useState(false), [pictures, setPictures] = React.useState([]), [sent, setSent] = React.useState(0), [call, setCall] = React.useState('');
          window.openPhoto = () => setPhoto(true);
          return h('div', { className: 'app-shell' },
            h('aside', { className: 'sidebar mobile-hide' }, 'Synthetic conversations'),
            h('main', { className: 'main-panel mobile-show' },
              h('header', { className: 'conversation-head' }, h('button', { className: 'icon-button back-mobile', 'aria-label': '戻る' }, '←'), h('div', { className: 'avatar' }, 'S'), h('strong', null, 'Sample')),
              h('div', { className: 'call-actions' }, ...['音声通話', 'ビデオ通話'].map(label => h('button', { key: label, onClick: () => setCall(label), 'aria-label': label }, '☎'))),
              h('div', { className: 'messages' },
                h('div', { className: 'message-row' }, h('div', { className: 'message-avatar-slot' }, h('div', { className: 'avatar' }, 'S')), h('div', { className: 'message-stack' }, h('div', { className: 'bubble' }, 'Synthetic incoming'))),
                ...pictures.map((url, i) => h('div', { className: 'message-row own', key: i }, h('div', { className: 'message-stack media-stack' }, h('div', { className: 'bubble image-bubble' }, h('div', { className: 'media-content', style: { '--media-ratio': '0.6666667' } }, h('button', { className: 'photo-open media-frame' }, h('img', { src: url, alt: 'Synthetic photo' }))))))),
                sent > 0 && h('div', { className: 'message-row own' }, h('div', { className: 'message-stack' }, h('div', { className: 'bubble' }, 'Synthetic outgoing'))),
                h('div', { className: 'message-row own call-row' }, h('div', { className: 'message-stack' }, h(CallNotice, { content: { t: 'call', o: 'failed' }, outgoing: true, time: '12:00' })))),
              h('form', { className: 'composer', onSubmit: e => { e.preventDefault(); setSent(n => n + 1); } }, h('button', { type: 'button', className: 'attachment-button', onClick: () => setPhoto(true), 'aria-label': '添付' }, '+'), h('button', { type: 'button', 'aria-label': 'スタンプ' }, '□'), h('textarea', { rows: 1, 'aria-label': 'メッセージ' }), h('button', { type: 'submit', 'aria-label': '送信' }, '↑')),
              photo && h(PhotoEditor, { file, onClose: () => setPhoto(false), onConfirm: async blob => { setPictures(rows => [...rows, URL.createObjectURL(blob)]); setPhoto(false); } }),
              call && h('div', { className: 'call-overlay', role: 'dialog', 'aria-label': '通話' }, h('h2', null, call), h('div', { className: 'call-controls' }, h('button', null, 'ミュート'), h('button', { onClick: () => setCall('') }, '通話を終了')))));
        }
        createRoot(document.getElementById('root')).render(h(Fixture));
      }, reactPath);
      const composer = page.getByRole('textbox', { name: 'メッセージ' }); await composer.waitFor();
      const initial = await composer.boundingBox();
      assert.equal(await composer.evaluate(el => getComputedStyle(el).fontSize), '16px');
      await composer.focus(); await page.evaluate(() => window.openPhoto());
      await page.getByRole('dialog', { name: '写真を送信' }).waitFor();
      if (touch) {
        const select = page.getByRole('combobox', { name: '切り抜き' });
        assert.equal(await select.evaluate(el => getComputedStyle(el).fontSize), '16px');
      }
      const sendPhoto = page.getByRole('dialog', { name: '写真を送信' }).getByRole('button', { name: '送信', exact: true });
      await sendPhoto.click(); await page.getByRole('dialog', { name: '写真を送信' }).waitFor({ state: 'hidden' });
      await page.getByRole('img', { name: 'Synthetic photo' }).waitFor();
      assert.equal(Math.round((await composer.boundingBox()).width), Math.round(initial.width));
      await composer.fill('Synthetic'); await page.getByRole('button', { name: '送信', exact: true }).dblclick();
      for (const label of ['音声通話', 'ビデオ通話']) {
        const button = page.getByRole('button', { name: label, exact: true });
        assert.equal(await button.evaluate(el => getComputedStyle(el).touchAction), 'manipulation');
        await button.click(); await page.getByRole('button', { name: '通話を終了' }).click();
      }
      const viewport = await page.evaluate(() => ({ scale: visualViewport.scale, offset: visualViewport.offsetLeft, overflow: document.documentElement.scrollWidth - innerWidth, meta: document.querySelector('meta[name=viewport]').content }));
      assert.equal(viewport.scale, 1); assert.equal(viewport.offset, 0); assert.ok(viewport.overflow <= 1, JSON.stringify(viewport));
      assert.doesNotMatch(viewport.meta, /user-scalable\s*=\s*no|maximum-scale/);
      assert.equal(Math.round((await composer.boundingBox()).width), Math.round(initial.width)); assert.deepEqual(errors, []);
      // 13px を受け継ぐログインの文字とタブレットの入力欄を、本物のアカウントなしで別々に確かめる。
      if (touch) {
        const fields = await page.evaluate(() => {
          const form = document.createElement('div'); form.className = 'auth-card'; form.innerHTML = '<label>Sample<input type="email"></label><label>Sample<input type="password"></label><input class="invite-field">'; document.body.append(form);
          const sizes = [...form.querySelectorAll('input')].map(el => parseFloat(getComputedStyle(el).fontSize)); form.remove(); return sizes;
        });
        assert.deepEqual(fields, [16, 16, 20]);
      }
      if (width === 390) await page.screenshot({ path: new URL(`${name.toLowerCase()}-touch-chat.png`, output).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
      console.log(`PASS ${name} ${width}px: photo dialog return, send, call controls, editable sizes, viewport and horizontal fit.`);
      await context.close();
    }
  } finally { await browser.close(); }
}
