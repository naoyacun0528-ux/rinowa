import { friendlyMessage } from "./errorText";
import { useUpdateBlocker } from './appCache';
import { useEffect, useState, type ReactNode } from 'react';
import { enableNotifications } from './notifications';
import { BrandMark } from './BrandMark';
import { BusyButton } from './BusyButton';
import { StartupSplash } from './StartupSplash';
import { homeScreen, iphoneBrowser, availableInstallPrompt, clearInstallPrompt, type InstallPrompt } from './browserSupport';
import { InstallGuide, installTitle, useHomeScreen } from './InstallGuide';
// 初回ログインの案内は全画面で、1枚ずつ設定して横に進む。0 ホーム画面 → 1 通知 → 2 バックアップ → 3 おわり。
const setupPages = 4;
export function GettingStarted({ uid, backup, backupReady, onCompleted, onSignOut }: { uid: string; backup: (onSkip: () => void) => ReactNode; backupReady: boolean; onCompleted: () => void; onSignOut: () => void }) {
  const progressKey = `rinowa-setup-step:${uid}`;
  const [step, setStep] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(progressKey));
      if (saved === 2 || saved === 3) return saved;
      if (saved === 1 && !(iphoneBrowser() && !homeScreen())) return saved;
    } catch { /* Show the guide if optional progress storage is unavailable. */ }
    // OSの許可だけでは、通知の宛先が登録できたとは言えない。
    return homeScreen() ? 1 : 0;
  });
  const [prompt, setPrompt] = useState<InstallPrompt | null>(availableInstallPrompt()), [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  const installed = useHomeScreen();
  const needsHomeScreen = iphoneBrowser() && !installed;
  useUpdateBlocker(busy);
  function next(value: number) { setStep(value); setMessage(''); try { localStorage.setItem(progressKey, String(value)); } catch { /* Progress is optional. */ } }
  // バックアップが済んだら（済んでいる端末も）最後の1枚へ。ここで閉じず、「はじめる」を押してもらう。
  useEffect(() => { if (step === 2 && backupReady) next(3); }, [step, backupReady]);
  useEffect(() => { if (installed && step === 0) next(1); }, [installed, step]);
  useEffect(() => {
    const capture = () => setPrompt(availableInstallPrompt());
    const installed = () => { setPrompt(null); next(1); };
    window.addEventListener('rinowa-install-ready', capture); window.addEventListener('appinstalled', installed);
    return () => { window.removeEventListener('rinowa-install-ready', capture); window.removeEventListener('appinstalled', installed); };
  }, []);
  if (step === 2 && backupReady) return <StartupSplash/>;
  return <div className="setup-overlay"><section className={`setup-card ${step === 2 ? 'setup-backup' : ''}`} role="dialog" aria-modal="true" aria-label="Rinowaの初期設定">
    <div className="setup-dots" aria-hidden="true">{Array.from({ length: setupPages }, (_, i) => <span key={i} className={i === step ? 'on' : ''}/>)}</div>
    <div className="setup-slide" key={step}>
    {step === 3 ? <div className="setup-done">
      <div className="setup-done-mark" aria-hidden="true">✓</div>
      <h1>準備ができました</h1>
      <p>Rinowa へようこそ。<br/>これから、大切な人とのやり取りを、ゆっくり楽しんでください。</p>
      <button className="primary wide setup-primary" onClick={onCompleted}>はじめる</button>
    </div> : <>
    <div className="auth-brand"><BrandMark/><span>Rinowa</span></div>
    {step < 2 ? <><h1>{step === 0 || needsHomeScreen ? installTitle() : '通知をオンにする'}</h1>
      {step === 0 || needsHomeScreen ? <><InstallGuide/>{prompt && !iphoneBrowser() && <button className="primary wide setup-primary" disabled={busy} onClick={async () => {
        setBusy(true);
        try { await prompt.prompt(); const choice = await prompt.userChoice; clearInstallPrompt(); setPrompt(null); if (choice.outcome === 'accepted') next(1); else setMessage('追加を中止しました。ブラウザのメニューから後で追加できます。'); }
        catch { clearInstallPrompt(); setPrompt(null); setMessage('ブラウザのメニューから追加してください。'); }
        finally { setBusy(false); }
      }}>{installTitle()}</button>}
      <button className="text-button setup-secondary" disabled={busy} onClick={() => next(needsHomeScreen ? 2 : 1)}>{needsHomeScreen ? '通知なしでブラウザを使う' : '追加せずにブラウザで使う'}</button></> : <>
        <p>メッセージが届いたらお知らせします。次の画面で「許可」を押してください。</p>
        <BusyButton className="primary wide setup-primary" busy={busy} busyLabel="通知を設定しています…" onClick={async () => {
          setBusy(true);
          try { await enableNotifications(uid); next(2); }
          catch (error) { setMessage(friendlyMessage(error, '通知を設定できませんでした')); }
          finally { setBusy(false); }
        }}>通知をオンにする</BusyButton>
        <button className="text-button setup-secondary" disabled={busy} onClick={() => next(2)}>通知を使わずに続ける</button>
      </>}
    </> : <>{backup(() => next(3))}</>}
    {message && <p role="status">{message}</p>}
    <button className="text-button setup-secondary" disabled={busy} onClick={onSignOut}>別のアカウントでログイン</button>
    </>}
    </div>
  </section></div>;
}
