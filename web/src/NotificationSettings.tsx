import { friendlyMessage } from "./errorText";
import { useEffect, useState } from 'react';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { disableNotifications, enableNotifications, notificationEnabled, notificationPermissionHint, refreshPushPreferences } from './notifications';
import { iphoneBrowser } from './browserSupport';
import { InstallGuide, useHomeScreen } from './InstallGuide';

export function NotificationSettings({
  uid,
  showBody,
  onUnregisterPush,
}: {
  uid: string;
  showBody: boolean;
  onUnregisterPush?: (pushDevice: string) => Promise<unknown>;
}) {
  const [enabled, setEnabled] = useState(false), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const installed = useHomeScreen();
  const needsHomeScreen = iphoneBrowser() && !installed;
  useEffect(() => {
    let alive = true;
    const refresh = () => { void notificationEnabled(uid).then(value => { if (alive) setEnabled(value); }).catch(() => { if (alive) setMessage('通知の状態を確認できません。接続を確認してください。'); }).finally(() => { if (alive) setLoading(false); }); };
    refresh(); window.addEventListener('focus', refresh);
    return () => { alive = false; window.removeEventListener('focus', refresh); };
  }, [uid, installed]);
  async function toggle() {
    if (busy || loading) return;
    setBusy(true); setMessage(enabled ? '通知をオフにしています…' : '通知を設定しています…');
    try {
      // 通信より前、タップの直後に呼ぶ（そうしないとブラウザが許可を求めさせない）。
      if (enabled) await disableNotifications(uid, onUnregisterPush); else await enableNotifications(uid);
      setEnabled(!enabled); setMessage(enabled ? 'このブラウザの通知をオフにしました' : 'このブラウザの通知をオンにしました');
    } catch (error) { setMessage(friendlyMessage(error, '通知を設定できませんでした')); }
    finally { setBusy(false); }
  }
  return <>{needsHomeScreen ? <><h2>ホーム画面のRinowaで通知を使う</h2><InstallGuide/></> : <><p>このブラウザでメッセージと通話の通知を受け取ります。</p><div className="notification-row"><span><strong>通知</strong><small>{loading ? '確認しています…' : enabled ? 'オン' : 'オフ'}</small></span><button className="setting-switch" role="switch" aria-label="通知" aria-checked={enabled} disabled={loading || busy} onClick={() => void toggle()}><span/></button></div></>}<div className="notification-row"><span><strong>通知に本文を表示</strong><small>通知を見られる人には、メッセージの内容も見えます。</small></span><button className="setting-switch" role="switch" aria-label="通知に本文を表示" aria-checked={showBody} disabled={busy} onClick={async () => { setBusy(true); try { await setDoc(doc(db, 'users', uid, 'settings', 'app'), { notificationShowsBody: !showBody, updatedAt: serverTimestamp() }, { merge: true }); await refreshPushPreferences(uid, !showBody); setMessage('本文の表示設定を変更しました'); } catch { setMessage('設定を保存できませんでした。もう一度お試しください。'); } finally { setBusy(false); } }}><span/></button></div>{message && <p role="status">{message}</p>}{typeof Notification !== 'undefined' && Notification.permission === 'denied' && <p>{notificationPermissionHint()}</p>}</>;
}
