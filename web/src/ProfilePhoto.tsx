import { useCallback, useSyncExternalStore } from 'react';
import { doc, getDocFromCache, onSnapshot } from 'firebase/firestore';
import { db } from './firebase';
type Photo = { url: string; listeners: Set<() => void>; stop?: () => void };
const photos = new Map<string, Photo>();
function subscribe(uid: string | undefined, changed: () => void) {
  if (!uid) return () => {};
  let photo = photos.get(uid);
  if (!photo) { photo = { url: '', listeners: new Set() }; photos.set(uid, photo); }
  const entry = photo; entry.listeners.add(changed);
  if (!entry.stop) {
    let revision = 0;
    const update = (bytes?: Uint8Array<ArrayBuffer>) => {
      const previous = entry.url;
      entry.url = bytes ? URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' })) : '';
      entry.listeners.forEach(listener => listener());
      if (previous) URL.revokeObjectURL(previous);
    };
    // 見出し・一覧・メッセージの行で、一人につき一つの写真の購読を共有する。
    const reference = doc(db, 'users', uid, 'public', 'photo');
    void getDocFromCache(reference).then(item => { if (!revision && photos.get(uid) === entry && item.exists()) update(item.data()?.bytes?.toUint8Array()); }).catch(() => {});
    entry.stop = onSnapshot(reference, item => {
      // キャッシュが空・通信エラーでも、保存済みの写真を消さない。
      if (!item.exists() && item.metadata.fromCache) return;
      revision++; update(item.data()?.bytes?.toUint8Array());
    }, () => {});
  }
  return () => {
    entry.listeners.delete(changed);
    queueMicrotask(() => {
      if (entry.listeners.size || photos.get(uid) !== entry) return;
      entry.stop?.(); if (entry.url) URL.revokeObjectURL(entry.url); photos.delete(uid);
    });
  };
}
export function ProfilePhoto({ uid, name }: { uid?: string; name: string }) {
  const listen = useCallback((changed: () => void) => subscribe(uid, changed), [uid]);
  const snapshot = useCallback(() => uid ? photos.get(uid)?.url || '' : '', [uid]);
  const url = useSyncExternalStore(listen, snapshot, () => '');
  return url ? <img className="profile-photo" src={url} alt={name}/> : <>{[...name].slice(0, 1).join('') || 'R'}</>;
}
