import { doc, onSnapshot, runTransaction, serverTimestamp, type Unsubscribe } from 'firebase/firestore';
import { db } from './firebase';
export type BackupDestination = { provider: 'google-drive'; email: string; accountId: string; setupComplete?: boolean };
const reference = (owner: string) => doc(db, 'users', owner, 'settings', 'backup');
export function observeDestination(owner: string, changed: (value: BackupDestination | null) => void, failed: (error: Error) => void): Unsubscribe {
  return onSnapshot(reference(owner), result => changed(result.exists() && result.data().provider === 'google-drive' ? result.data() as BackupDestination : null), failed);
}
export async function rememberDestination(owner: string, account: { email: string; accountId: string }) {
  if (!account.email || !account.accountId) throw new Error('Googleドライブの保存先を確認できません');
  const destination: BackupDestination = { provider: 'google-drive', email: account.email, accountId: account.accountId };
  await runTransaction(db, async transaction => {
    const previous = await transaction.get(reference(owner));
    if (previous.exists() && previous.data().accountId !== account.accountId) throw new Error(`設定済みの保存先 (${previous.data().email}) と異なるGoogleアカウントです。同じアカウントを選んでください。`);
    if (!previous.exists()) transaction.set(reference(owner), { ...destination, setupComplete: false, updatedAt: serverTimestamp() });
    else if (previous.data().email !== account.email) transaction.set(reference(owner), { email: account.email, updatedAt: serverTimestamp() }, { merge: true });
  });
  return destination;
}
// 記録するのは設定で選んだことだけ。このブラウザの鍵が保存済みである証拠ではない。
export async function completeBackupSetup(owner: string, accountId: string) {
  await runTransaction(db, async transaction => {
    const current = await transaction.get(reference(owner));
    if (!current.exists() || current.data().accountId !== accountId) throw new Error('保存先を確認できません。接続し直してください。');
    transaction.set(reference(owner), { setupComplete: true, updatedAt: serverTimestamp() }, { merge: true });
  });
}
