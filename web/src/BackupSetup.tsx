import { friendlyMessage } from "./errorText";
import { useUpdateBlocker } from './appCache';
import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { BusyButton } from './BusyButton';
import { auth } from './firebase';
import type { WebCrypto } from './crypto';
import { observeDestination, completeBackupSetup, type BackupDestination } from './backupDestination';
import { connectDrive, driveSession, renewDriveSession, prepareDriveAuthorization, listDrive, uploadDrive } from './drive';
import { createBackup, saveBackupSettings } from './automaticBackup';
import { BACKUP_PASSWORD_HINT, validBackupPassword } from './backupPassword';

export function BackupSetup({ user, engine, onSkip }: { user: User; engine: WebCrypto; onSkip: () => void }) {
  const [destination, setDestination] = useState<BackupDestination | null>(null);
  const [connection, setConnection] = useState(driveSession(user.uid));
  const [ready, setReady] = useState(false), [listed, setListed] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [password, setPassword] = useState(''), [again, setAgain] = useState('');
  useUpdateBlocker(busy);
  const token = connection && connection.accountId === destination?.accountId ? connection.token : '';
  useEffect(() => observeDestination(user.uid, setDestination, () => {}), [user.uid]);
  useEffect(() => {
    let alive = true;
    void prepareDriveAuthorization().then(() => { if (alive) setReady(true); }).catch(() => { if (alive) setError('接続画面を準備できませんでした。通信を確認してください。'); });
    void renewDriveSession(user).then(value => { if (alive && value) setConnection(value); }).catch(() => {});
    return () => { alive = false; };
  }, [user.uid]);
  useEffect(() => {
    if (!token || !connection) return;
    let alive = true; setListed(false);
    void listDrive(token).then(async rows => {
      if (!alive || auth.currentUser?.uid !== user.uid) return;
      // 既にバックアップがあれば設定は飛ばす。空のブラウザのデータで上書きしない。
      if (rows.length) await completeBackupSetup(user.uid, connection.accountId);
      if (alive) setListed(true);
    }).catch(() => { if (alive) setError('保存先を確認できませんでした。Googleドライブに接続し直してください。'); });
    return () => { alive = false; };
  }, [token, connection?.accountId, user.uid]);
  async function connect() {
    if (busy) return; setBusy(true); setError('');
    try {
      const value = await connectDrive(user, destination);
      const session = driveSession(user.uid);
      setConnection(session || { ...value, expires: Date.now() + 3000000 });
    } catch (e) { setError(friendlyMessage(e, '接続できませんでした。')); }
    finally { setBusy(false); }
  }
  async function save() {
    if (busy || !token || !listed || !validBackupPassword(password) || password !== again) return;
    setBusy(true); setError('');
    try {
      const bytes = await createBackup(user.uid, [], engine, password);
      if (auth.currentUser?.uid !== user.uid) throw new Error('ログインし直してください。');
      await uploadDrive(token, bytes, true);
      if (auth.currentUser?.uid !== user.uid) throw new Error('ログインし直してください。');
      // このブラウザで実際に復旧できる証拠は、共有の設定状態とは分けて持つ。
      await saveBackupSettings(user.uid, { password, enabled: true, lastSaved: Date.now(), verifiedAt: Date.now(), deviceKey: engine.fingerprint().key });
      await completeBackupSetup(user.uid, connection!.accountId);
    } catch (e) { setError(friendlyMessage(e, '保存できませんでした。')); }
    finally { setBusy(false); }
  }
  return <div className="backup-setup">
    <h1>{token ? 'バックアップ用パスワード' : 'やり取りをバックアップ'}</h1>
    {token ? <>
      <p className="password-hint">{BACKUP_PASSWORD_HINT}</p>
      <label className="field-label">パスワード<input className="field" type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} disabled={busy}/></label>
      <label className="field-label">パスワード（確認）<input className="field" type="password" autoComplete="new-password" value={again} onChange={event => setAgain(event.target.value)} disabled={busy}/></label>
      <BusyButton className="primary wide setup-primary" busy={busy || !listed} busyLabel={busy ? '保存しています…' : '保存先を確認しています…'} disabled={!validBackupPassword(password) || password !== again} onClick={() => void save()}>保存して始める</BusyButton>
      {error && <button className="text-button setup-secondary" disabled={busy || !ready} onClick={() => void connect()}>Googleドライブに接続し直す</button>}
    </> : <>
      <p>データが消えたときに復元できるよう、Googleドライブに保存します。</p>
      <BusyButton className="primary wide setup-primary" busy={busy || (!ready && !error)} busyLabel={busy ? '接続しています…' : '接続を準備しています…'} disabled={!ready} onClick={() => void connect()}>Googleドライブに連携</BusyButton>
    </>}
    {error && <p role="alert">{error}</p>}
    <button className="text-button setup-secondary" disabled={busy} onClick={onSkip}>今はバックアップしない</button>
    <p className="backup-skip-hint">バックアップなしでは、データが消えると復元できない場合があります。後から設定できます。</p>
  </div>;
}
