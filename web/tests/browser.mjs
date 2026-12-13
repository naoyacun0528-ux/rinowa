import { existsSync } from 'node:fs';
// CIはPlaywrightが導入したChromium、手元では既存ブラウザか明示指定を使う。
export function browserExecutable() {
  if (process.env.TEST_BROWSER) return process.env.TEST_BROWSER;
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  return process.platform === 'win32' && existsSync(chrome) ? chrome : undefined;
}
