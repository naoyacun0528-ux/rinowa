import { useEffect, useState } from 'react';
import { androidBrowser, homeScreen, installInstructions, iphoneBrowser } from './browserSupport';

export function useHomeScreen() {
  const [installed, setInstalled] = useState(homeScreen);
  useEffect(() => {
    const mode = matchMedia('(display-mode: standalone)');
    const refresh = () => setInstalled(homeScreen());
    mode.addEventListener('change', refresh);
    window.addEventListener('pageshow', refresh);
    window.addEventListener('focus', refresh);
    return () => { mode.removeEventListener('change', refresh); window.removeEventListener('pageshow', refresh); window.removeEventListener('focus', refresh); };
  }, []);
  return installed;
}

export function InstallGuide() {
  if (!iphoneBrowser()) return <p>{installInstructions()}</p>;
  const chrome = /CriOS/.test(navigator.userAgent);
  return <div className="install-guide">
    <p>追加はブラウザのメニューから行います。</p>
    <ol>
      <li>{chrome ? 'Chromeの共有メニューを開く' : 'ブラウザの共有メニュー（四角から上向きの矢印）を開く'}</li>
      <li>「ホーム画面に追加」→「追加」を押す<small>「Webアプリとして開く」がある場合はオンにしてください。</small></li>
      <li>ホーム画面のRinowaアイコンを押す<small>開いたRinowaで「通知をオンにする」→「許可」を押してください。</small></li>
    </ol>
  </div>;
}

export function installTitle() { return iphoneBrowser() || androidBrowser() ? 'ホーム画面に追加' : 'アプリをインストール'; }
