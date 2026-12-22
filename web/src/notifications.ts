import { appCheckHeaders } from './attestation';
import { getMessaging, getToken, isSupported } from 'firebase/messaging';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { app, auth, db } from './firebase';
import pushConfig from './push-config.json';
import { homeScreen, iphoneBrowser } from './browserSupport';
import { pushSettings, setPushPreferences } from './pushStorage';

export async function notifyPeers(conversationId: string, type = 'message', callId = '', messageId = '') {
  if (import.meta.env.VITE_FIREBASE_EMULATOR === '1' || !auth.currentUser) return;
  // 表示名はサーバーが確かめて決める。先にプロフィールを読む必要はない。
  const response = await fetch('/api/push.php', { method: 'POST', keepalive: true, signal: AbortSignal.timeout(10000), headers: { ...(await appCheckHeaders()), Authorization: `Bearer ${await auth.currentUser.getIdToken()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId, type, callId, messageId, body: type === 'call' ? '通話の着信です' : '新しいメッセージ' }) });
  // 断られた通知は、やり直しても同じ。通信や混雑のときだけ、あとでやり直す。
  if (response.status >= 400 && response.status < 500 && ![401, 408, 429].includes(response.status)) return;
  if (!response.ok) throw new Error('通知を配信できませんでした。メッセージは保存されています。');
}
function deviceId() {
  let id = localStorage.getItem('rinowa-notification-device');
  if (!id) { id = `web-${crypto.randomUUID()}`; localStorage.setItem('rinowa-notification-device', id); }
  return id;
}
export function notificationPermissionHint() {
  return iphoneBrowser() && homeScreen()
    ? '端末の「設定」→「通知」→「Rinowa」で通知を許可してから、もう一度オンにしてください。'
    : 'ブラウザのサイト設定でRinowaの通知を許可してから、もう一度オンにしてください。';
}
export async function enableNotifications(uid: string) {
  if (iphoneBrowser() && !homeScreen()) throw new Error('ホーム画面のRinowaアイコンから開いて、通知をオンにしてください。');
  if (typeof Notification === 'undefined' || !navigator.serviceWorker) throw new Error('このブラウザでは通知を利用できません。対応する最新のブラウザで開いてください。');
  // 非同期の機能確認より前に、タップの処理の中で許可を求める（iOS で許可を出せるように）。
  if (Notification.permission === 'denied') throw new Error(notificationPermissionHint());
  const permissionRequest = Notification.permission === 'granted' ? Promise.resolve('granted') : Notification.requestPermission();
  const permission = await permissionRequest;
  if (permission !== 'granted') throw new Error(permission === 'denied' ? notificationPermissionHint() : '通知の許可を閉じました。もう一度押して「許可」を選んでください。');
  if (!await isSupported()) throw new Error('このブラウザでは通知を利用できません。対応する最新のブラウザで開いてください。');
  // 版付きワーカーを固定URLへ戻さない。更新待ちのキャッシュも維持する。
  const registration = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL)
    || await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: 'none' });
  await navigator.serviceWorker.ready;
  const token = await getToken(getMessaging(app), { serviceWorkerRegistration: registration, vapidKey: import.meta.env.VITE_FIREBASE_VAPID_KEY || pushConfig.vapidKey });
  if (auth.currentUser?.uid !== uid) throw new Error('ログインし直してください');
  await setDoc(doc(db, 'users', uid, 'devices', deviceId()), { fcmToken: token, platform: 'web', updatedAt: serverTimestamp() }, { merge: true });
  const settings = (await getDoc(doc(db, 'users', uid, 'settings', 'app'))).data();
  await setPushPreferences(uid, true, settings?.notificationShowsBody !== false);
}
export async function disableNotifications(
  uid: string,
  unregisterRemote?: (pushDevice: string) => Promise<unknown>,
) {
  // 通知登録の削除は確認済み端末の合言葉付きでサーバー経由にする（Firestore の直接削除は未確認端末を締め出すため禁止）。
  // 断られても続ける。下で購読を解除すれば、残った登録には何も届かず、サーバーが次の配信で片付ける。
  if (unregisterRemote) await unregisterRemote(deviceId()).catch(() => {});
  // アプリの既存の worker で購読を解除する。開いたばかりの設定画面で
  // Firebase の deleteToken を呼ぶと、既定の /firebase-messaging-sw.js を登録しようとすることがある。
  // 通知を切る・退会するためだけに、トークンや worker を作らない。
  const registration = await navigator.serviceWorker?.getRegistration(import.meta.env.BASE_URL);
  const subscription = await registration?.pushManager?.getSubscription();
  if (subscription && !await subscription.unsubscribe()) throw new Error('通知を停止できませんでした。もう一度お試しください');
  await setPushPreferences(uid, false, true);
}
export async function notificationEnabled(uid: string) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
  const local = await pushSettings(uid);
  const registered = !!(await getDoc(doc(db, 'users', uid, 'devices', deviceId()))).data()?.fcmToken;
  if (!local && registered) { const account = (await getDoc(doc(db, 'users', uid, 'settings', 'app'))).data(); await setPushPreferences(uid, true, account?.notificationShowsBody !== false); }
  return registered && local?.enabled !== false;
}
export async function refreshPushPreferences(uid: string, showBody: boolean) {
  const local = await pushSettings(uid);
  if (local) await setPushPreferences(uid, local.enabled, showBody);
}
