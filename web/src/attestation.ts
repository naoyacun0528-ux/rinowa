import type { FirebaseApp } from 'firebase/app';
import { initializeAppCheck, getToken, ReCaptchaEnterpriseProvider, type AppCheck } from 'firebase/app-check';
let attestation: AppCheck | undefined;
export function configureAttestation(app: FirebaseApp) {
  const siteKey = import.meta.env.VITE_APPCHECK_SITE_KEY;
  // 登録済みとは仮定しない。鍵が無ければ、今の APK・Web の利用はそのまま。
  if (!siteKey || import.meta.env.VITE_FIREBASE_EMULATOR === '1') return;
  attestation = initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(siteKey), isTokenAutoRefreshEnabled: true });
}
export async function appCheckHeaders(): Promise<Record<string, string>> {
  if (!attestation) return {};
  try { return { 'X-Firebase-AppCheck': (await getToken(attestation)).token }; }
  catch { return {}; } // 正規のトークンの試験が通るまで、サーバーは「記録だけ」のまま。
}
