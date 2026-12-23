import { useCallback, useEffect, useRef, useState } from 'react';
import { onIdTokenChanged, type User } from 'firebase/auth';
import { auth } from './firebase';

/** [marked] は、証明に端末の印が入っているか（crypto.ts の sealSession）。無いうちは Firestore を読めない。 */
type Session = { account: User | null | undefined; authorized: boolean; marked: boolean; checking: boolean; problem: string };

export function useAuthorizedAccount() {
  const [session, setSession] = useState<Session>({ account: undefined, authorized: false, marked: false, checking: true, problem: '' });
  const generation = useRef(0);
  const accept = useCallback(async (account: User | null) => {
    const token = ++generation.current;
    if (!account) { setSession({ account: null, authorized: false, marked: false, checking: false, problem: '' }); return; }
    setSession(previous => previous.account?.uid === account.uid ? previous : { account, authorized: false, marked: false, checking: true, problem: '' });
    try {
      // 再読み込みでは、保存済みの ID トークンより先にプロフィールの情報が変わる。
      // 変わりうる emailVerified ではなく、Firestore が確かめるのと同じ値を使う。
      // 通信が悪いと、トークンの更新が終わらず、起動がアイコンのまま止まる。
      // 数秒待って終わらなければ、手元のログイン情報で先に開く（本当の認可はサーバーとRulesが毎回行う）。
      const result = await Promise.race([account.getIdTokenResult(), new Promise<null>(resolve => setTimeout(() => resolve(null), 4000))]);
      if (token !== generation.current || auth.currentUser?.uid !== account.uid) return;
      const authorized = result
        ? result.signInProvider !== 'password' || result.claims.email_verified === true
        : account.providerData.some(item => item.providerId !== 'password') || account.emailVerified;
      // 証明を読めなかったときは、印はあるとみなす。無ければ sealSession が付け、もう一度ここに来る。
      setSession({ account, authorized, marked: !result || typeof result.claims.device === 'string', checking: false, problem: '' });
    } catch {
      if (token !== generation.current || auth.currentUser?.uid !== account.uid) return;
      // 通信の失敗で更新できないときも、手元の情報でログイン済みのまま開く。
      if (account.providerData.some(item => item.providerId !== 'password') || account.emailVerified) { setSession({ account, authorized: true, marked: true, checking: false, problem: '' }); return; }
      setSession({ account, authorized: false, marked: false, checking: false, problem: 'ログイン状態を確認できませんでした。接続を確認して、もう一度お試しください。' });
    }
  }, []);
  useEffect(() => {
    const stop = onIdTokenChanged(auth, account => { void accept(account); });
    return () => { generation.current++; stop(); };
  }, [accept]);
  const user = session.authorized ? session.account : null;
  return { ...session, user, member: session.marked ? user : null, refresh: () => accept(auth.currentUser) };
}
