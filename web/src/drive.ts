import { appCheckHeaders } from './attestation';
import { type User } from 'firebase/auth';
import client from './drive-client.json';
import { rememberDestination, type BackupDestination } from './backupDestination';
import { auth } from './firebase';
import { backupName, isBackupName, staleBackups } from './backupRetention';
export type DriveItem = { id: string; name: string; modifiedTime: string; size: string };
type TokenReply = { access_token?: string; expires_in?: number; error?: string };
type IdentityServices = { accounts: { oauth2: { initTokenClient: (options: { client_id: string; scope: string; hint?: string; callback: (reply: TokenReply) => void; error_callback: () => void }) => { requestAccessToken: (options: { prompt: string }) => void }; initCodeClient: (options: { client_id: string; scope: string; hint?: string; ux_mode: 'popup'; select_account: boolean; callback: (reply: { code?: string }) => void; error_callback: () => void }) => { requestCode: () => void } } } };
declare global { interface Window { google?: IdentityServices } }
let identityReady: Promise<void> | undefined;
const sessions = new Map<string, { token: string; accountId: string; expires: number }>();
export function driveSession(uid: string) {
  const value = sessions.get(uid);
  return auth.currentUser?.uid === uid && value && value.expires > Date.now() + 30000 ? value : null;
}
export function forgetDriveSession(uid: string) { sessions.delete(uid); }
type SessionReply = { connected: boolean; token: string; accountId: string; email: string; expiresIn: number };
async function serverSession(user: User, value: { kind: 'connect' | 'refresh' | 'disconnect'; code?: string; accountId?: string }): Promise<SessionReply> {
  const response = await fetch('/api/drive-session.php', { method: 'POST', headers: { ...(await appCheckHeaders()), 'Content-Type': 'application/json', 'X-Requested-With': 'XmlHttpRequest', Authorization: `Bearer ${await user.getIdToken()}` }, body: JSON.stringify(value) });
  if (!response.ok) throw new Error(response.status === 409 ? '設定済みの保存先と異なるGoogleアカウントか、再度の許可が必要です。同じGoogleアカウントで接続し直してください。' : 'Googleドライブに接続できません。もう一度お試しください。');
  return response.json();
}
function rememberSession(user: User, value: SessionReply) {
  if (auth.currentUser?.uid !== user.uid) throw new Error('ログインし直してください');
  sessions.set(user.uid, { token: value.token, accountId: value.accountId, expires: Date.now() + value.expiresIn * 1000 - 60000 });
  window.dispatchEvent(new Event('rinowa-drive-connected'));
  return driveSession(user.uid);
}
const refreshing = new Map<string, Promise<ReturnType<typeof driveSession>>>();
export async function renewDriveSession(user: User) {
  const existing = driveSession(user.uid); if (existing) return existing;
  if (import.meta.env.VITE_FIREBASE_EMULATOR === '1') return null;
  if (refreshing.has(user.uid)) return refreshing.get(user.uid)!;
  const pending = (async () => { const value = await serverSession(user, { kind: 'refresh' }); if (!value.connected) { sessions.delete(user.uid); return null; } await rememberDestination(user.uid, { email: value.email, accountId: value.accountId }); return rememberSession(user, value); })().finally(() => refreshing.delete(user.uid));
  refreshing.set(user.uid, pending); return pending;
}
export async function disconnectDrive(user: User) { if (import.meta.env.VITE_FIREBASE_EMULATOR !== '1') await serverSession(user, { kind: 'disconnect' }); forgetDriveSession(user.uid); }
export function prepareDriveAuthorization() {
  if (window.google?.accounts.oauth2) return Promise.resolve();
  return identityReady ||= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script'); script.src = 'https://accounts.google.com/gsi/client'; script.async = true;
    script.onload = () => window.google?.accounts.oauth2 ? resolve() : reject(new Error('Googleの接続画面を準備できません'));
    script.onerror = () => { identityReady = undefined; script.remove(); reject(new Error('Googleの接続画面を読み込めません。接続を確認してください。')); };
    document.head.append(script);
  });
}
// Drive の許可は Rinowa のログインとは別。パスワードのアカウントでも、
// Rinowa のアカウントを切り替えたり作ったりせずに Google Drive へ保存できる。
export async function connectDrive(user: User, expected: BackupDestination | null) {
  if (!window.google?.accounts.oauth2) throw new Error('Googleの接続画面を準備しています。もう一度お試しください。');
  if (import.meta.env.VITE_FIREBASE_EMULATOR !== '1') {
    // ポップアップはタップの処理の中で開く。コードの引き換えはサーバーが行う。
    const code = await new Promise<string>((resolve, reject) => {
      window.google!.accounts.oauth2.initCodeClient({ client_id: client.clientId, scope: 'https://www.googleapis.com/auth/drive.appdata', ux_mode: 'popup', select_account: !expected, ...(expected ? { hint: expected.email } : {}), callback: reply => reply.code ? resolve(reply.code) : reject(new Error('Googleの許可を取得できませんでした')), error_callback: () => reject(new Error('Googleへの接続を中止しました')) }).requestCode();
    });
    const value = await serverSession(user, { kind: 'connect', code, accountId: expected?.accountId || '' });
    await rememberDestination(user.uid, { email: value.email, accountId: value.accountId });
    rememberSession(user, value); return { token: value.token, accountId: value.accountId };
  }
  const token = await new Promise<string>((resolve, reject) => {
    const authorization = window.google!.accounts.oauth2.initTokenClient({
      client_id: client.clientId, scope: 'https://www.googleapis.com/auth/drive.appdata',
      ...(expected ? { hint: expected.email } : {}),
      callback: reply => reply.access_token ? resolve(reply.access_token) : reject(new Error('Googleドライブの許可を取得できませんでした。')),
      error_callback: () => reject(new Error('Googleドライブへの接続を完了できませんでした。')),
    });
    authorization.requestAccessToken({ prompt: expected ? '' : 'select_account' });
  });
  const about = await (await request(token, 'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,permissionId)')).json();
  if (auth.currentUser?.uid !== user.uid) throw new Error('Rinowaのアカウントが変更されました。接続し直してください。');
  await rememberDestination(user.uid, { email: about.user?.emailAddress, accountId: about.user?.permissionId });
  sessions.set(user.uid, { token, accountId: about.user.permissionId, expires: Date.now() + 50 * 60000 });
  window.dispatchEvent(new Event('rinowa-drive-connected'));
  return { token, accountId: about.user.permissionId as string };
}
async function request(token: string, url: string, init: RequestInit = {}) {
  const response = await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`Googleドライブにアクセスできません (${response.status})。接続し直してください。`);
  return response;
}
export async function listDrive(token: string): Promise<DriveItem[]> {
  const parameters = new URLSearchParams({ spaces: 'appDataFolder', orderBy: 'modifiedTime desc', fields: 'nextPageToken,files(id,name,modifiedTime,size)', pageSize: '100', q: "trashed = false and name contains 'rinowa-'" });
  const items: DriveItem[] = [];
  do {
    const page = await (await request(token, `https://www.googleapis.com/drive/v3/files?${parameters}`)).json();
    items.push(...(page.files || []).filter((file: DriveItem) => isBackupName(file.name)));
    if (items.length > 10000) throw new Error('バックアップが多すぎます。ドライブの整理が必要です');
    if (!page.nextPageToken) break;
    parameters.set('pageToken', page.nextPageToken);
  } while (true);
  return items;
}
export async function uploadDrive(token: string, bytes: Uint8Array<ArrayBuffer>, verify = false) {
  const boundary = `rinowa-${crypto.randomUUID()}`;
  const metadata = JSON.stringify({ name: backupName(Date.now()), parents: ['appDataFolder'] });
  const body = new Blob([`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`, bytes, `\r\n--${boundary}--\r\n`]);
  const saved = await (await request(token, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body })).json();
  if (!saved.id) throw new Error('バックアップの保存を確認できませんでした。もう一度お試しください。');
  if (verify) {
    const received = await downloadDrive(token, saved.id);
    const expectedHash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const actualHash = new Uint8Array(await crypto.subtle.digest('SHA-256', received));
    if (bytes.length !== received.length || !expectedHash.every((value, index) => actualHash[index] === value)) throw new Error('保存したバックアップを確認できませんでした。もう一度保存してください。');
  }
  const items = await listDrive(token);
  const kept = new Set(items);
  for (const item of staleBackups(items)) {
    try { await request(token, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(item.id)}`, { method: 'DELETE' }); kept.delete(item); }
    catch { break; } // 新しいバックアップは保存済み。古いものの片付けは次の保存でやり直す。
  }
  return items.filter(item => kept.has(item));
}
// アカウント削除で本人が選んだときだけ呼ぶ。1件でも消せなければ失敗にする。
export async function deleteAllDrive(token: string) {
  let removed = 0;
  for (const item of await listDrive(token)) {
    const response = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(item.id)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    if (response.status === 404) continue;
    if (!response.ok) throw new Error(`Googleドライブのバックアップを削除できません (${response.status})。`);
    removed++;
  }
  return removed;
}
export async function downloadDrive(token: string, id: string) {
  const response = await request(token, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`);
  const limit = 64 * 1024 * 1024;
  if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw new Error('バックアップが大きすぎます'); }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('バックアップを読み込めません');
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) { await reader.cancel(); throw new Error('バックアップが大きすぎます'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}
