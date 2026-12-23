import { assertActiveOwner } from './accountStorage';
import { arrayUnion, deleteField, doc, runTransaction, serverTimestamp, updateDoc, type Firestore } from 'firebase/firestore';

/** 同期の情報は残す。取り消しの印は、元の本文を見た人にだけ出す。 */
export async function retractMessage(db: Firestore, conversationId: string, messageId: string, owner: string, members: string[]) {
  const reference = doc(db, 'conversations', conversationId, 'messages', messageId);
  await runTransaction(db, async tx => {
    const message = await tx.get(reference);
    if (message.data()?.retractedAt) return;
    const sentAt = message.data()?.sentAt?.toMillis?.();
    if (!sentAt) throw Error('Message not confirmed');
    const others = members.filter(id => id !== owner);
    // 1人ずつ待つと、人数の多いグループで時間切れになる。
    const receipts = await Promise.all(others.map(member => tx.get(doc(db, 'conversations', conversationId, 'reads', member))));
    const seenBy = others.filter((_, index) => (receipts[index].data()?.lastReadAt?.toMillis?.() || 0) >= sentAt);
    tx.update(reference, {
    retractedAt: serverTimestamp(),
    retractedSeenBy: seenBy,
    ciphertext: deleteField(),
    text: deleteField(),
    stickerId: deleteField(),
    mediaThumb: deleteField(),
    });
  });
}

export function retractionVisible(owner: string, sender: string, seenBy: string[] | undefined, locallySeen: boolean) {
  return seenBy === undefined || (owner === sender ? seenBy.some(id => id !== owner) : seenBy.includes(owner) || locallySeen);
}
export function confirmViewedRetraction(db: Firestore, conversation: string, id: string, owner: string) {
  return updateDoc(doc(db, 'conversations', conversation, 'messages', id), { retractedSeenBy: arrayUnion(owner) });
}
function viewedKey(owner: string, conversation: string) { return 'rinowa-viewed:' + JSON.stringify([owner, conversation]); }
export function loadViewed(owner: string, conversation: string): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(viewedKey(owner, conversation)) || '[]')); }
  catch { return new Set(); }
}
export function saveViewed(owner: string, conversation: string, ids: Set<string>) {
  try { assertActiveOwner(owner); localStorage.setItem(viewedKey(owner, conversation), JSON.stringify([...ids].slice(-1000))); } catch { /* Session proof still works if storage is unavailable. */ }
}
