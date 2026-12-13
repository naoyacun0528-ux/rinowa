import { doc, getDocFromServer, onSnapshot } from 'firebase/firestore';
import { db } from './firebase';

export type WebRelease = { version: string; revision: string };
export function parseRelease(value: unknown): WebRelease | null {
  const release = value as Partial<WebRelease> | null;
  return release && typeof release.version === 'string' && /^\d+\.\d+\.\d+$/.test(release.version)
    && typeof release.revision === 'string' && /^[a-f0-9]{20}$/.test(release.revision)
    ? { version: release.version, revision: release.revision } : null;
}
export function newerRelease(version: string, current: string) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return false;
  const candidate = version.split('.').map(Number), installed = current.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (candidate[i] !== installed[i]) return candidate[i] > installed[i];
  return false;
}
export function watchWebRelease(receive: (release: WebRelease) => void) {
  let delivered = '';
  return onSnapshot(doc(db, 'appReleases', 'web'), { includeMetadataChanges: true }, snapshot => {
    // 古いキャッシュの情報で、再開した・オフラインのページを古い版に戻さない。
    if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
    const release = parseRelease(snapshot.data());
    if (!release || delivered === `${release.version}:${release.revision}`) return;
    delivered = `${release.version}:${release.revision}`;
    receive(release);
  }, () => { /* Terminal listener errors recover on a new startup or an explicit settings check. */ });
}
export async function publishedWebRelease() {
  const release = parseRelease((await getDocFromServer(doc(db, 'appReleases', 'web'))).data());
  if (!release) throw new Error('アップデート情報を取得できませんでした');
  return release;
}
