import { useUpdateBlocker } from './appCache';
import { useEffect, useState } from 'react';
import { indexedDBLocalPersistence, createUserWithEmailAndPassword, OAuthProvider, reload, sendPasswordResetEmail, setPersistence, signInWithEmailAndPassword, signInWithPopup, signInWithCredential, signOut, type User } from 'firebase/auth';
import { auth } from './firebase';
import { googleCredential, prepareGoogleLogin } from './googleLogin';
import { BrandMark } from './BrandMark';
import { BusyButton } from './BusyButton';
import { BACKUP_PASSWORD_HINT, validBackupPassword } from './backupPassword';
import { accountMail, confirmEmail, authError, type ClientConfig, verificationSettings } from './accountSetup';

export function EmailAction({ onDone }: { onDone: () => void }) {
  const [message, setMessage] = useState('メールアドレスを確認しています…');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    const params = new URLSearchParams(location.search), code = params.get('oobCode');
    if (!code || params.get('mode') !== 'verifyEmail') { setMessage('確認用のリンクが見つかりません'); setFailed(true); return; }
    confirmEmail(code).then(async () => {
      if (auth.currentUser) { await reload(auth.currentUser); await auth.currentUser.getIdToken(true); }
      if (alive) { history.replaceState(history.state, '', location.pathname); onDone(); }
    }).catch(error => { if (alive) { setMessage(authError(error)); setFailed(true); } });
    return () => { alive = false; };
  }, []);
  return <div className="auth-page"><div className="auth-card"><div className="auth-brand"><BrandMark/><span>Rinowa</span></div><h1>メールアドレスの確認</h1><p role="status">{!failed && <span className="button-spinner" aria-hidden="true"/>}{message}</p>{failed && <button className="primary wide" onClick={() => { history.replaceState(history.state, '', location.pathname); onDone(); }}>ログイン画面へ</button>}</div></div>;
}

export function VerifyEmail({ user }: { user: User }) {
  const [message, setMessage] = useState(user.emailVerified ? '確認結果を反映しています…' : '確認メールを送信しています…'), [busy, setBusy] = useState(true), [confirming, setConfirming] = useState(false);
  useEffect(() => { let alive = true; void accountMail(user, 'verify').then(result => { if (alive) setMessage(result.alreadySent ? '確認メールはすでに送信済みです。届いていない場合は下のボタンから送り直してください。' : result.pending ? 'メールの送信が遅れています。自動で再試行します。しばらく待っても届かない場合は送り直してください。' : '確認メールを送信しました。メール内のリンクを開いてください。届かない場合は迷惑メールもご確認ください。'); }).catch(error => { if (alive) setMessage(authError(error)); }).finally(() => { if (alive) setBusy(false); }); return () => { alive = false; }; }, [user.uid]);
  useEffect(() => {
    let running = false, alive = true;
    const refresh = async () => {
      if (running || document.visibilityState !== 'visible') return;
      running = true;
      try {
        await reload(user);
        if (alive && user.emailVerified) { setConfirming(true); await user.getIdToken(true); }
      } catch {
        if (alive) { setConfirming(false); setMessage('接続を確認してください。つながると自動で続きます。'); }
      } finally { running = false; }
    };
    void refresh(); const timer = setInterval(() => void refresh(), 4000);
    window.addEventListener('focus', refresh); window.addEventListener('pageshow', refresh); document.addEventListener('visibilitychange', refresh);
    return () => { alive = false; clearInterval(timer); window.removeEventListener('focus', refresh); window.removeEventListener('pageshow', refresh); document.removeEventListener('visibilitychange', refresh); };
  }, [user]);
  return <div className="auth-page"><div className="auth-card"><div className="auth-brand"><BrandMark/><span>Rinowa</span></div><h1>メールをご確認ください</h1><p>{user.email} に届いたメールのリンクを開いて、登録を完了してください。</p><p>確認できると、自動でRinowaが開きます。</p><p role="status">{(confirming || busy) && <span className="button-spinner" aria-hidden="true"/>}{confirming ? '確認できました。Rinowaを開いています…' : message}</p>{!confirming && <><button className="text-button" disabled={busy} onClick={async () => { setBusy(true); setMessage('確認メールを送信しています…'); try { const result = await accountMail(user, 'verify', true); setMessage(result.pending ? 'メールの送信が遅れています。自動で再試行します。' : '確認メールを送り直しました。メール内のリンクを開いてください。'); } catch (error) { setMessage(authError(error)); } finally { setBusy(false); } }}>メールが届かない場合は送り直す</button><button className="text-button subtle" onClick={() => void signOut(auth)}>別のアカウントでログイン</button></>}</div></div>;
}

export function AuthScreen({ onError, error, config }: { onError: (message: string) => void; error: string; config: ClientConfig }) {
  useEffect(() => { void setPersistence(auth, indexedDBLocalPersistence).catch(error => onError(authError(error))); }, []);
  const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [again, setAgain] = useState('');
  const [register, setRegister] = useState(false);
  // いま動いている操作。押したボタンだけに、処理中の印を出す。
  const [running, setRunning] = useState<'' | 'mail' | 'google.com' | 'apple.com' | 'oidc.line' | 'reset'>('');
  const busy = running !== '';
  useUpdateBlocker(busy);
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (busy) return; setRunning('mail'); onError('');
    try {
      await setPersistence(auth, indexedDBLocalPersistence);
      if (register) {
        if (!validBackupPassword(password)) throw new Error(BACKUP_PASSWORD_HINT);
        if (password !== again) throw new Error('パスワードが一致しません');
        const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
        void credential; // 最初の送信とその結果は、確認画面が受け持つ。
      } else await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (error) { onError(authError(error)); } finally { setRunning(''); setPassword(''); setAgain(''); }
  }
  useEffect(() => { void prepareGoogleLogin().catch(error => onError(authError(error))); }, []);
  async function googleLogin() {
    if (busy) return; setRunning('google.com'); onError('');
    try { const credential = await googleCredential(); await signInWithCredential(auth, credential); } catch (error) { onError(authError(error)); } finally { setRunning(''); }
  }
  async function social(name: 'apple.com' | 'oidc.line', provider: OAuthProvider) {
    if (busy) return; setRunning(name); onError('');
    try { await signInWithPopup(auth, provider); } catch (error) { onError(authError(error)); } finally { setRunning(''); }
  }
  async function resetPassword() {
    if (busy) return; onError('');
    if (!email.trim()) { onError('メールアドレスを入力してください'); return; }
    setRunning('reset');
    try { await sendPasswordResetEmail(auth, email.trim(), verificationSettings); onError('再設定用メールを送信しました'); } catch (error) { onError(authError(error)); } finally { setRunning(''); }
  }
  return <div className="auth-page"><div className="auth-card"><div className="auth-brand"><BrandMark/><span>Rinowa</span></div><h1>{register ? '新しいアカウント' : 'おかえりなさい'}</h1><p>大切なやり取りを、ここから。</p>{error && <div className="error" role="alert">{error}</div>}<BusyButton className="google-button" busy={running === 'google.com'} disabled={busy} onClick={() => void googleLogin()}>{running !== 'google.com' && <img src={`${import.meta.env.BASE_URL}google-g.png`} width="20" height="20" alt=""/>}Googleで続ける</BusyButton>{config.appleLogin && <BusyButton className="provider-button apple-button" busy={running === 'apple.com'} disabled={busy} onClick={() => { const provider = new OAuthProvider('apple.com'); provider.addScope('email'); provider.addScope('name'); void social('apple.com', provider); }}>Appleで続ける</BusyButton>}{config.lineLogin && <BusyButton className="provider-button line-button" busy={running === 'oidc.line'} disabled={busy} onClick={() => { const provider = new OAuthProvider('oidc.line'); provider.addScope('openid'); provider.addScope('profile'); void social('oidc.line', provider); }}>LINEで続ける</BusyButton>}<div className="auth-divider">またはメールアドレスで</div><form onSubmit={submit}><label>メールアドレス<input type="email" required value={email} onChange={e => setEmail(e.target.value)} autoComplete="email"/></label><label>パスワード<input type="password" required minLength={register ? 8 : 6} maxLength={register ? 16 : undefined} value={password} onChange={e => setPassword(e.target.value)} autoComplete={register ? 'new-password' : 'current-password'}/></label>{register && <><p className="password-hint">{BACKUP_PASSWORD_HINT}</p><label>パスワード（確認）<input type="password" required maxLength={16} value={again} onChange={e => setAgain(e.target.value)} autoComplete="new-password"/></label></>}<BusyButton className="primary wide" busy={running === 'mail'} busyLabel={register ? '登録しています…' : 'ログインしています…'} disabled={busy || (register && (!validBackupPassword(password) || password !== again))}>{register ? '確認メールを送って登録する' : 'ログイン'}</BusyButton></form><button className="text-button" disabled={busy} onClick={() => { setRegister(!register); setPassword(''); setAgain(''); onError(''); }}>{register ? 'すでにアカウントをお持ちの方' : '新しくアカウントを作る'}</button>{!register && <BusyButton className="text-button subtle" busy={running === 'reset'} busyLabel="メールを送っています…" disabled={busy} onClick={() => void resetPassword()}>パスワードを忘れた場合</BusyButton>}</div></div>;
}
