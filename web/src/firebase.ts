import { friendlyMessage } from "./errorText";
import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth } from 'firebase/auth';
import { connectFirestoreEmulator, initializeFirestore, persistentLocalCache, persistentMultipleTabManager, terminate } from 'firebase/firestore';
import { resumeAccountErasure } from './accountStorage';
import { configureAttestation } from './attestation';
import config from './firebase-config.json';

// ローカル試験の設定漏れで本番にテスト利用者を作らない。実接続は明示指定する。
if (import.meta.env.DEV && location.hostname === '127.0.0.1' && import.meta.env.VITE_FIREBASE_EMULATOR !== '1' && import.meta.env.VITE_ALLOW_LIVE !== '1') {
  throw new Error('ローカル実行は VITE_FIREBASE_EMULATOR=1 を設定してください。実サービスの開発確認は VITE_ALLOW_LIVE=1 で指定します。');
}

try { await resumeAccountErasure(); }
catch (error) {
  const root = document.getElementById('root');
  if (root) { const message = document.createElement('p'), retry = document.createElement('button'); message.textContent = friendlyMessage(error, '端末のデータを削除できませんでした'); retry.textContent = 'もう一度確認'; retry.onclick = () => location.reload(); root.replaceChildren(message, retry); }
  throw error;
}
export const app = initializeApp(config);
configureAttestation(app);
export const auth = getAuth(app);
export const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
let stopping: Promise<void> | undefined;
export function stopLocalFirestore() { return stopping ||= terminate(db); }
window.addEventListener('rinowa-account-retired', () => { void stopLocalFirestore().catch(() => {}); });
if (import.meta.env.VITE_FIREBASE_EMULATOR === '1') {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}
