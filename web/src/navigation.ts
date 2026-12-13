import { useCallback, useEffect, useRef, useState } from 'react';

export type AccountPage = 'account' | 'profile' | 'appearance' | 'privacy' | 'notifications' | 'backup' | 'login' | 'devices' | 'feedback' | 'delete' | 'version';
export type Screen = { page: 'chats' | 'invite' | 'account' | 'safety'; conversation: string | null; account: AccountPage; stickers?: boolean };
type Entry = { screen: Screen; owner: string | null; depth: number };
const home: Screen = { page: 'chats', conversation: null, account: 'account' };
function entry(): Entry | null {
  const value = history.state?.rinowaNavigation;
  if (!value || !['chats', 'invite', 'account', 'safety'].includes(value.screen?.page) ||
      !['account', 'profile', 'appearance', 'privacy', 'notifications', 'backup', 'login', 'devices', 'feedback', 'delete', 'version'].includes(value.screen?.account) ||
      !(value.screen.conversation === null || typeof value.screen.conversation === 'string') ||
      !(value.screen.stickers === undefined || typeof value.screen.stickers === 'boolean') ||
      !(value.owner === null || typeof value.owner === 'string') || !Number.isSafeInteger(value.depth) || value.depth < 0) return null;
  return value;
}
// ブラウザの履歴に入れるのは画面の名前だけ。メッセージ・鍵・入力内容は入れない。
export function useNavigation(owner: string | null | undefined) {
  const [screen, setScreen] = useState<Screen>(() => entry()?.screen || home);
  const ownerRef = useRef(owner); ownerRef.current = owner;
  useEffect(() => {
    const apply = () => {
      const stored = entry();
      setScreen(stored && (ownerRef.current === undefined || stored.owner === ownerRef.current) ? stored.screen : home);
    };
    if (!entry()) history.replaceState({ ...history.state, rinowaNavigation: { screen: home, owner: ownerRef.current || null, depth: 0 } }, '');
    window.addEventListener('popstate', apply);
    return () => window.removeEventListener('popstate', apply);
  }, []);
  useEffect(() => {
    if (owner === undefined) return;
    const stored = entry();
    if (stored?.owner === owner) return;
    const next = stored?.owner ? home : stored?.screen || home;
    history.replaceState({ ...history.state, rinowaNavigation: { screen: next, owner, depth: 0 } }, '');
    setScreen(next);
  }, [owner]);
  const navigate = useCallback((next: Screen, replace = false) => {
    const stored = entry();
    if (stored && stored.owner === ownerRef.current && JSON.stringify(stored.screen) === JSON.stringify(next)) return;
    const depth = stored && stored.owner === ownerRef.current ? stored.depth : 0;
    history[replace ? 'replaceState' : 'pushState']({ ...history.state, rinowaNavigation: { screen: next, owner: ownerRef.current || null, depth: replace ? depth : depth + 1 } }, '');
    setScreen(next);
  }, []);
  const back = useCallback((fallback: Screen = home) => {
    const stored = entry();
    if (stored && stored.owner === ownerRef.current && stored.depth > 0) history.back();
    else navigate(fallback, true);
  }, [navigate]);
  const setStickers = useCallback((open: boolean) => {
    // 送信が終わったあとで、古い「閉じる」処理が呼ばれることがある（その時点で
    // 画面はもう閉じている）。会話から二重に戻らない。
    const stored = entry();
    if (!stored || stored.owner !== ownerRef.current || stored.owner !== owner) return;
    const current = stored.screen;
    if (current.page !== 'chats' || !current.conversation || current.conversation !== screen.conversation) return;
    if (open) navigate({ ...current, stickers: true });
    else if (current.stickers) back({ ...current, stickers: false });
  }, [owner, screen.conversation, navigate, back]);
  const backFromChat = useCallback(() => {
    if (screen.stickers) setStickers(false);
    else back(home);
  }, [screen.stickers, setStickers, back]);
  return { screen, navigate, back, setStickers, backFromChat };
}

/** 設定の各ページの題名。見出しと、アカウント画面の一覧の両方がこれを使う。 */
export const accountPageTitles: Record<AccountPage, string> = {
  account: 'アカウント',
  profile: 'プロフィール',
  appearance: '表示モード',
  notifications: '通知',
  privacy: 'プライバシー',
  backup: 'バックアップ',
  login: 'ログイン方法',
  devices: 'ログイン中の端末',
  feedback: 'フィードバック',
  version: 'バージョン',
  delete: 'アカウントを削除',
};

/** アカウント画面の一覧に並べるページ（上から順）。 */
export const accountMenuPages: AccountPage[] = ['profile', 'appearance', 'notifications', 'privacy', 'backup', 'login', 'devices', 'feedback', 'version', 'delete'];
