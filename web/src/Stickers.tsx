import { friendlyMessage } from "./errorText";
import { useEffect, useState } from 'react';
import { addDoc, arrayUnion, Bytes, collection, doc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { digest, imageBytes, imageMime } from './media';
import { MessageBody } from './MessageBody';
import { PhotoEditor } from './PhotoEditor';

export const builtInStickers = ['st_iine', 'st_arigato', 'st_ok', 'st_ukeru', 'st_gomen', 'st_tasukaru', 'st_otsukare', 'st_matteru'];
export function Stickers({ uid, disabled, onSend, onClose, onError }: { uid: string; disabled: boolean; onSend: (id: string) => Promise<void>; onClose: () => void; onError: (error: string) => void }) {
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [owned, setOwned] = useState<string[]>([]), [favorites, setFavorites] = useState<string[]>([]), [tab, setTab] = useState('all'), [busy, setBusy] = useState(false);
  const library = doc(db, 'users', uid, 'stickerLibrary', 'owned');
  useEffect(() => onSnapshot(library, item => { setOwned(item.data()?.ownedStickerIds || []); setFavorites(item.data()?.favoriteStickerIds || []); }, e => onError(friendlyMessage(e))), [uid]);
  async function create(file: Blob) {
    setBusy(true);
    try {
      const image = await imageBytes(file, 512, .8, 200 * 1024, .4, true), bytes = image.bytes;
      const reference = await addDoc(collection(db, 'stickers'), { ownerId: uid, bytes: Bytes.fromUint8Array(bytes), contentHash: await digest(bytes), widthPx: image.w, heightPx: image.h, format: imageMime(bytes) === 'image/png' ? 'Png' : 'Webp', createdAt: serverTimestamp() });
      await setDoc(library, { ownedStickerIds: arrayUnion(reference.id), updatedAt: serverTimestamp() }, { merge: true });
      setPhotoFile(null);
    } finally { setBusy(false); }
  }
  const ids = tab === 'favorites' ? favorites : [...new Set([...builtInStickers, ...owned])];
  return <section className="sticker-panel">{photoFile && <PhotoEditor file={photoFile} title="スタンプを作る" confirmLabel="作成" busy={busy} onClose={() => setPhotoFile(null)} onConfirm={edited => create(edited)}/>}<header><strong>スタンプ</strong><button onClick={onClose} aria-label="スタンプを閉じる">×</button></header><div className="sticker-tabs"><button onClick={() => setTab('all')}>すべて</button><button onClick={() => setTab('favorites')}>お気に入り</button><label>作る<input type="file" accept="image/*" disabled={busy} onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) setPhotoFile(file); }}/></label></div><div className="sticker-grid">{ids.map(id => <div key={id}><button disabled={disabled || busy} onClick={async () => { setBusy(true); try { await onSend(id); await setDoc(library, { recentStickerIds: [id], updatedAt: serverTimestamp() }, { merge: true }); } catch (e) { onError(friendlyMessage(e)); } finally { setBusy(false); } }}><MessageBody content={{ t: 'sticker', s: id }}/></button><button aria-label="お気に入りに登録" onClick={async () => { try { await setDoc(library, { favoriteStickerIds: favorites.includes(id) ? favorites.filter(value => value !== id) : [...favorites, id], updatedAt: serverTimestamp() }, { merge: true }); } catch (e) { onError(friendlyMessage(e)); } }}>{favorites.includes(id) ? '★' : '☆'}</button></div>)}</div></section>;
}
