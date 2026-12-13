import { getDocFromServer, setDoc, Timestamp, type DocumentReference } from 'firebase/firestore';

export function mergeReadPositions(known: Record<string, number>, incoming: Record<string, number>) {
  const result = { ...known };
  for (const [uid, at] of Object.entries(incoming)) if (Number.isFinite(at) && at > 0) result[uid] = Math.max(result[uid] || 0, at);
  return result;
}

/** 既読が戻らないことは Rules が守る。普通は、トランザクションの読み取りなしの1回の書き込みで済む。 */
export async function advanceReadReceipt(reference: DocumentReference, through: number): Promise<void> {
  try {
    await setDoc(reference, { lastReadAt: Timestamp.fromMillis(through) });
  } catch (error) {
    if ((error as { code?: string }).code !== 'permission-denied') throw error;
    const confirmed = await getDocFromServer(reference);
    if ((confirmed.data()?.lastReadAt?.toMillis?.() || 0) < through) throw error;
  }
}
