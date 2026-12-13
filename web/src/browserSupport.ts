export type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
export function homeScreen() { return matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true; }
export function iphoneBrowser() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
export function androidBrowser() { return /Android/.test(navigator.userAgent); }
export function installInstructions() {
  if (iphoneBrowser()) return /CriOS/.test(navigator.userAgent)
    ? 'Chromeの共有メニューから「ホーム画面に追加」を選んでください。追加したRinowaから開くと、通知を受け取れます。'
    : '共有メニューから「ホーム画面に追加」を選んでください。追加したRinowaから開くと、通知を受け取れます。';
  const browser = /Edg\//.test(navigator.userAgent) ? 'Edge' : /Chrome\//.test(navigator.userAgent) ? 'Chrome' : 'ブラウザ';
  if (androidBrowser()) return `${browser}のメニューから「ホーム画面に追加」または「アプリをインストール」を選ぶと、次からアイコンを押すだけで開けます。`;
  if (browser === 'Edge') return 'Edgeのメニューの「アプリ」からRinowaをインストールすると、次からアプリとして開けます。';
  return `${browser}のアドレスバーにあるインストールボタン、またはメニューからRinowaをインストールすると、次からアプリとして開けます。`;
}
let installPrompt: InstallPrompt | null = null;
// インストールは、設定画面より前のログイン画面で可能になることがある。
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); installPrompt = event as InstallPrompt; window.dispatchEvent(new Event('rinowa-install-ready')); });
window.addEventListener('appinstalled', () => { installPrompt = null; });
export function availableInstallPrompt() { return installPrompt; }
export function clearInstallPrompt() { installPrompt = null; }
