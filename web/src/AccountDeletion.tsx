import { useState } from 'react';
import type { User } from 'firebase/auth';
import { BusyButton } from './BusyButton';
import { availableDeletionMethods } from './accountReauthentication';

export function AccountDeletion({ user, busy, driveEmail, onDelete }: { user: User; busy: boolean; driveEmail: string | null; onDelete: (method: string, password: string, eraseDrive: boolean) => void }) {
  const methods = availableDeletionMethods(user);
  const [method, setMethod] = useState(methods[0]?.id || '');
  const [password, setPassword] = useState(''), [confirmed, setConfirmed] = useState(false);
  // 既定は残す。本人が選ぶまで何も消さない。
  const [eraseDrive, setEraseDrive] = useState(false);
  const name = methods.find(value => value.id === method)?.name;
  return <>
    <p>アカウントを削除すると、このアカウントではログインできなくなります。相手が持っている会話の履歴は残ります。この操作は取り消せません。</p>
    {methods.length > 1 && <label className="field-label">本人確認の方法<select className="field" disabled={busy} value={method} onChange={event => { setMethod(event.target.value); setPassword(''); }}>{methods.map(value => <option key={value.id} value={value.id}>{value.name}</option>)}</select></label>}
    {method === 'password'
      ? <label className="field-label">現在のパスワード<input className="field" type="password" autoComplete="current-password" disabled={busy} value={password} onChange={event => setPassword(event.target.value)}/></label>
      : name ? <p>{name}で本人確認します。Rinowaへの登録に使ったアカウントを選んでください。</p>
      : <p>本人確認に使えるログイン方法がありません。ログインし直してください。</p>}
    {driveEmail && <>
      <p>{driveEmail} のGoogleドライブに、Rinowaのバックアップが保存されています。</p>
      <label className="row-button"><input type="radio" name="drive-backup" disabled={busy} checked={!eraseDrive} onChange={() => setEraseDrive(false)}/>バックアップを残す（あとからGoogleドライブの設定で削除できます）</label>
      <label className="row-button"><input type="radio" name="drive-backup" disabled={busy} checked={eraseDrive} onChange={() => setEraseDrive(true)}/>バックアップも削除する（削除できなかったときは、アカウントも削除しません）</label>
    </>}
    <label className="row-button"><input type="checkbox" disabled={busy} checked={confirmed} onChange={event => setConfirmed(event.target.checked)}/>削除することを確認しました</label>
    <BusyButton className="primary wide danger" busy={busy} busyLabel="削除しています…" disabled={!confirmed || !name || (method === 'password' && !password)} onClick={() => onDelete(method, password, !!driveEmail && eraseDrive)}>{method === 'password' ? 'アカウントを削除' : `${name}で本人確認して削除`}</BusyButton>
  </>;
}
