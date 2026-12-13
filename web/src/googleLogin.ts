import { GoogleAuthProvider } from 'firebase/auth';
import { prepareDriveAuthorization } from './drive';
import client from './drive-client.json';

export const prepareGoogleLogin = prepareDriveAuthorization;

// タップから直接 Google の選択画面を開く。ログインを終えるのに、別ドメインの
// Firebase の補助ページや、リダイレクト用の一時保存は要らない。
export function googleCredential() {
  if (!window.google?.accounts.oauth2) return Promise.reject(new Error('Googleのログイン画面を準備しています。少し待ってもう一度押してください。'));
  return new Promise<ReturnType<typeof GoogleAuthProvider.credential>>((resolve, reject) => {
    window.google!.accounts.oauth2.initTokenClient({
      client_id: client.clientId, scope: 'openid email profile',
      callback: reply => reply.access_token ? resolve(GoogleAuthProvider.credential(null, reply.access_token)) : reject(new Error('Googleでのログインを完了できませんでした。もう一度お試しください。')),
      error_callback: () => reject(new Error('Googleのログイン画面を閉じました。ポップアップが許可されているか確認して、もう一度お試しください。')),
    }).requestAccessToken({ prompt: 'select_account' });
  });
}
