import { EmailAuthProvider, OAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup, type User } from 'firebase/auth';
import { googleCredential } from './googleLogin';

export const deletionMethods = [
  { id: 'google.com', name: 'Google' },
  { id: 'apple.com', name: 'Apple' },
  { id: 'oidc.line', name: 'LINE' },
  { id: 'password', name: 'メールアドレスとパスワード' },
];
export function availableDeletionMethods(user: User) {
  return deletionMethods.filter(method => user.providerData.some(provider => provider.providerId === method.id));
}
/**
 * 削除のための本人確認を始める。ポップアップはここで、タップの直後に開く。
 *
 * Safari は、タップのあとに非同期の処理（IndexedDB の確認など）を挟むと、ポップアップを開かせず
 * 「ポップアップが閉じました」で終わる。だから、これを呼ぶのは、最初の await より前でなければならない。
 * 結果は呼び出し側が待つ。先に別の確認が失敗しても、未処理の拒否にならないようにしてある。
 */
export function beginDeletionProof(user: User, method: string, password: string) {
  const proof = reauthenticateForDeletion(user, method, password);
  proof.catch(() => {});
  return proof;
}
export async function reauthenticateForDeletion(user: User, method: string, password: string) {
  if (!availableDeletionMethods(user).some(value => value.id === method)) throw new Error('このログイン方法では本人確認できません');
  if (method === 'password') {
    if (!password || !user.email) throw new Error('現在のパスワードを入力してください');
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
  } else if (method === 'google.com') {
    // このクリックの中で Google の選択画面を開く。同じ人かどうかは Firebase が確かめる。
    await reauthenticateWithCredential(user, await googleCredential());
  } else {
    await reauthenticateWithPopup(user, new OAuthProvider(method));
  }
}
