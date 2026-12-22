import { useEffect, useState } from 'react';
import { collection, getDocs, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { db } from './firebase';
import type { WebCrypto } from './crypto';
import { parseEnvelope } from './envelope';
import { keepListening } from './resilience';
import { loadThread, loadPreviews, savePreview, messagePreview, type CachedMessage } from './threadCache';
import { loadViewed, retractionVisible } from './retractMessage';

export function useChatPreviews(uid: string | undefined, chats: { id: string; lastAt: number; preview: string }[], engine: WebCrypto | null) {
  const [view, setView] = useState<{ owner?: string; values: Record<string, { at: number; text: string; senderId: string }> }>({ values: {} });
  const signature = chats.filter(chat => chat.preview.includes('🔒')).map(chat => chat.id).sort().join('|');
  useEffect(() => {
    let alive = true;
    if (uid) void loadPreviews(uid).then(values => {
      if (alive) setView(previous => ({ owner: uid, values: { ...values, ...(previous.owner === uid ? previous.values : {}) } }));
    }).catch(() => {});
    return () => { alive = false; };
  }, [uid]);
  useEffect(() => {
    setView(previous => previous.owner === uid ? previous : { owner: uid, values: {} }); if (!uid) return;
    let alive = true;
    const stops: (() => void)[] = [];
    for (const id of signature.split('|').filter(Boolean)) {
      let latest: CachedMessage | undefined, generation = 0, selection = 0;
      const visible = (row: CachedMessage) => !row.retracted || retractionVisible(uid, row.senderId, row.retractedSeenBy, loadViewed(uid, id).has(row.id));
      let cached: CachedMessage[] = [];
      const publish = (row: CachedMessage) => {
        const text = messagePreview(row); if (!alive || !text) return;
        const value = { at: row.sentAt, text, senderId: row.senderId };
        setView(previous => ({ owner: uid, values: { ...(previous.owner === uid ? previous.values : {}), [id]: value } }));
        void savePreview(uid, id, value).catch(() => {});
      };
      const open = async () => {
        const row = latest, token = ++generation;
        if (!row) return;
        const saved = cached.find(item => item.id === row.id && item.ciphertext === row.ciphertext);
        if (!row.retracted && saved?.content) row.content = saved.content;
        if (!row.content && row.kind === 'enc' && row.ciphertext && engine && !row.retracted) {
          const result = await engine.decryptStatus(id, row.senderId, row.ciphertext);
          if (!alive || token !== generation) return;
          if (result.plaintext !== null) row.content = parseEnvelope(result.plaintext);
          // 会話を開くまで待たずに、同じアカウントの端末へ鍵を頼む（頼むのは1分に1回まで）。
          else if (result.problem === 'missing-key') engine.requestMissingKeys();
        }
        if (alive && token === generation) publish(row);
      };
      const hydrate = () => loadThread(uid, id).then(rows => {
        if (!alive) return;
        cached = rows;
        if (latest) return open();
        const row = rows.filter(visible).at(-1); if (row) publish(row);
      }).catch(() => {});
      void hydrate();
      const messageQuery = (count: number) => query(collection(db, 'conversations', id, 'messages'), orderBy('sentAt', 'desc'), limit(count));
      if (engine) stops.push(keepListening((connected, failed) => onSnapshot(messageQuery(1), result => {
        connected();
        const token = ++selection;
        const parse = (item: typeof result.docs[number]) => { const data = item.data(); return { id: item.id, senderId: data.senderId, kind: data.kind, ciphertext: data.ciphertext, text: data.text, sentAt: data.sentAt?.toMillis?.() || 0, retracted: 'retractedAt' in data, retractedSeenBy: data.retractedSeenBy } as CachedMessage; };
        latest = result.docs.map(parse).find(visible);
        if (latest) { void open().catch(() => {}); return; }
        if (alive && !result.metadata.fromCache) {
          const value = { at: 0, text: '', senderId: '' };
          setView(previous => ({ owner: uid, values: { ...(previous.owner === uid ? previous.values : {}), [id]: value } }));
          void savePreview(uid, id, value).catch(() => {});
        }
        // 最新のメッセージが表示なしで取り消されたときだけ、さらに前を見る。
        if (result.docs.length) void getDocs(messageQuery(200)).then(previous => {
          if (!alive || token !== selection) return;
          latest = previous.docs.map(parse).find(visible); return open();
        }).catch(() => {});
      }, failed)));
      const wake = () => { void open().catch(() => {}); };
      window.addEventListener('rinowa-room-keys', wake); window.addEventListener('rinowa-history-synced', wake);
      const saved = (event: Event) => { const detail = (event as CustomEvent).detail; if (detail?.uid === uid && detail?.conversation === id) void hydrate(); };
      window.addEventListener('rinowa-thread-saved', saved);
      stops.push(() => { generation++; window.removeEventListener('rinowa-room-keys', wake); window.removeEventListener('rinowa-history-synced', wake); window.removeEventListener('rinowa-thread-saved', saved); });
    }
    return () => { alive = false; stops.forEach(stop => stop()); };
  }, [uid, signature, engine]);
  // 会話の要約とメッセージは、別々に書かれることがある（Android）。
  // 時刻では同じメッセージかどうか分からない。要約の時刻より新しいことは求めず、
  // 最新メッセージの購読に従う。
  return view.owner === uid ? view.values : {};
}
