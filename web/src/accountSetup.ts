import { friendlyMessage } from "./errorText";
import { appCheckHeaders } from './attestation';
import { applyActionCode, sendEmailVerification, type User } from 'firebase/auth';
import { auth } from './firebase';
export type ClientConfig = { appleLogin: boolean; lineLogin: boolean; showHistorySyncNotice: boolean };
export const defaultClientConfig: ClientConfig = { appleLogin: false, lineLogin: false, showHistorySyncNotice: false };
export async function clientConfig(): Promise<ClientConfig> {
  if (import.meta.env.VITE_FIREBASE_EMULATOR === '1') return defaultClientConfig;
  try { const response = await fetch('/api/rinowa-config.php', { cache: 'no-store' }); if (!response.ok) return defaultClientConfig; const value = await response.json(); return { appleLogin: value.appleLogin === true, lineLogin: value.lineLogin === true, showHistorySyncNotice: value.showHistorySyncNotice === true }; } catch { return defaultClientConfig; }
}
export const verificationSettings = { url: 'https://rinowa.net/app/', handleCodeInApp: false };
export async function confirmEmail(code: string) {
  if (import.meta.env.VITE_FIREBASE_EMULATOR === '1') { await applyActionCode(auth, code); return; }
  const response = await fetch('/api/account-mail.php', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'confirm', code }) });
  if (!response.ok) throw new Error(response.status === 400 ? 'このリンクは使用済みか、有効期限が切れています。ログイン画面から確認メールを送り直してください。' : response.status === 429 ? '少し待ってから、このリンクをもう一度開いてください。' : '確認を完了できませんでした。接続を確認して、このリンクをもう一度開いてください。');
}
export async function accountMail(user: User, kind: 'verify' | 'complete', resend = false) {
  // 再送と、こちらのメールが使えないときは、別の送り手を使う。
  if (kind === 'verify' && (resend || import.meta.env.VITE_FIREBASE_EMULATOR === '1')) {
    await sendEmailVerification(user, verificationSettings); return { pending: false };
  }
  if (import.meta.env.VITE_FIREBASE_EMULATOR === '1') return { pending: false };
  let result: { pending?: boolean; alreadySent?: boolean; retryAfter?: number };
  try {
    const response = await fetch('/api/account-mail.php', { method: 'POST', signal: AbortSignal.timeout(18000), headers: { ...(await appCheckHeaders()), Authorization: `Bearer ${await user.getIdToken()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind }) });
    if (!response.ok) throw new Error(response.status === 429 ? '少し待ってから確認メールを送り直してください' : 'メールを送信できませんでした。もう一度お試しください。');
    result = await response.json();
  } catch (error) {
    if (kind !== 'verify') throw error;
    await sendEmailVerification(user, verificationSettings); return { pending: false };
  }
  if (kind === 'verify' && result.pending) { await sendEmailVerification(user, verificationSettings); return { pending: false }; }
  return result;
}
export function authError(error: unknown) {
  const code = (error as { code?: string })?.code;
  if (code === 'auth/user-mismatch') return 'Rinowaへの登録に使ったアカウントを選んでください。アカウントは削除されていません。';
  const messages: Record<string, string> = { 'auth/invalid-credential': 'メールアドレスとパスワードをご確認ください', 'auth/wrong-password': 'メールアドレスとパスワードをご確認ください', 'auth/user-not-found': 'メールアドレスとパスワードをご確認ください', 'auth/email-already-in-use': 'このメールアドレスは登録済みです。ログインまたはパスワードの再設定をお試しください。', 'auth/weak-password': '英字・数字・記号を含む半角8〜16文字のパスワードを入力してください', 'auth/password-does-not-meet-requirements': '英字・数字・記号を含む半角8〜16文字のパスワードを入力してください', 'auth/popup-blocked': 'ログイン画面を開けませんでした。ブラウザでポップアップを許可してから、もう一度お試しください。', 'auth/account-exists-with-different-credential': '以前使った方法でログインしてください。別のログイン方法は、ログイン後に追加できます。', 'auth/network-request-failed': '接続をご確認ください', 'auth/too-many-requests': '少し待ってからもう一度お試しください', 'auth/user-disabled': 'このアカウントは利用停止中です', 'auth/operation-not-allowed': 'このログイン方法はまだ利用できません' };
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return '';
  return messages[code || ''] || (code ? 'ログインを完了できませんでした。もう一度お試しください。' : friendlyMessage(error, 'もう一度お試しください'));
}
