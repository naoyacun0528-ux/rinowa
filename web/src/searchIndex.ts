import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  orderBy,
  query,
  startAfter,
  Timestamp,
  where,
  type DocumentData,
  type DocumentSnapshot,
} from "firebase/firestore";
import { assertActiveOwner } from "./accountStorage";
import type { WebCrypto } from "./crypto";
import { db } from "./firebase";
import { databaseTransaction, openDatabase, readRecord } from "./indexedDb";
import { parseEnvelope } from "./MessageBody";

/** 検索に掛かる1通。本文のあるメッセージだけ。 */
export type SearchRow = { id: string; sender: string; sentAt: number; text: string };
type State = { rows: SearchRow[]; pending: string[]; through: number; checkedAt: number };
type Sealed = { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; sealed: ArrayBuffer; touched: number };

// 復号済みの本文の控え。サーバーは本文を読めないので、検索は端末の中でする。
// 初回だけ全部読み、2回目からは新着と取り消しの分だけ読む。
const open = () => openDatabase("rinowa-search", 1, ["rows"]);
const empty = (): State => ({ rows: [], pending: [], through: 0, checkedAt: 0 });
const key = (uid: string, conversation: string) => JSON.stringify([uid, conversation]);
const bound = (id: string) => ({ name: "AES-GCM", additionalData: new TextEncoder().encode(id) });

async function load(uid: string, conversation: string): Promise<State> {
  const database = await open(),
    id = key(uid, conversation);
  try {
    const record = await readRecord<Sealed>(database, "rows", id);
    if (!record) return empty();
    const bytes = await crypto.subtle.decrypt({ ...bound(id), iv: record.iv }, record.key, record.sealed);
    return JSON.parse(new TextDecoder().decode(bytes)) as State;
  } catch {
    return empty(); // 読めない控えは、最初から作り直す。
  } finally {
    database.close();
  }
}

/** 控えに使ってよい量。ブラウザの空き容量の 0.5% まで、最大 50MB。 */
async function budget() {
  const estimate = await navigator.storage?.estimate?.().catch(() => null);
  if (!estimate?.quota) return 10 * 1024 * 1024;
  return Math.min(50 * 1024 * 1024, Math.max(0, (estimate.quota - (estimate.usage || 0)) / 200));
}

async function save(uid: string, conversation: string, state: State) {
  const id = key(uid, conversation);
  const secret = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ ...bound(id), iv }, secret, new TextEncoder().encode(JSON.stringify(state)));
  const limit = await budget();
  assertActiveOwner(uid);
  const database = await open();
  try {
    await databaseTransaction(database, "rows", "readwrite", (tx) => {
      const store = tx.objectStore("rows");
      store.put({ key: secret, iv, sealed, touched: Date.now() }, id);
      // 上限を超えたら、長く使っていない会話から捨てる。捨てた会話は、次に検索したとき読み直す。
      const entries: { id: IDBValidKey; touched: number; size: number }[] = [],
        request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          entries.push({ id: cursor.key, touched: cursor.value.touched || 0, size: cursor.value.sealed.byteLength });
          cursor.continue();
          return;
        }
        let total = entries.reduce((sum, entry) => sum + entry.size, 0);
        for (const entry of entries.sort((a, b) => a.touched - b.touched)) {
          if (total <= limit) break;
          store.delete(entry.id);
          total -= entry.size;
        }
      };
    });
  } finally {
    database.close();
  }
}

/** 端末にある分だけ。通信しない。 */
export const storedRows = async (uid: string, conversation: string) => (await load(uid, conversation)).rows;

/** 新着と取り消しを取り込んだ結果。つながらなければ、端末にある分を返す。 */
export async function refreshRows(uid: string, conversation: string, engine: WebCrypto): Promise<SearchRow[]> {
  const old = await load(uid, conversation);
  // 端末の時計が少し進んでいても、取り消しを聞き漏らさない。
  const checkedAt = Date.now() - 5 * 60_000;
  const messages = collection(db, "conversations", conversation, "messages");
  try {
    const [fresh, retracted] = await Promise.all([
      getDocsFromServer(query(messages, orderBy("sentAt"), startAfter(Timestamp.fromMillis(old.through)))),
      getDocsFromServer(query(messages, where("retractedAt", ">", Timestamp.fromMillis(old.checkedAt)))),
    ]);
    const retry = old.pending.slice(0, 100);
    const again = await Promise.all(retry.map((id) => getDocFromServer(doc(messages, id))));
    const documents: DocumentSnapshot<DocumentData>[] = [...fresh.docs, ...again.filter((item) => item.exists())];
    const gone = new Set(retracted.docs.map((item) => item.id));
    const rows = new Map(old.rows.map((row) => [row.id, row]));
    const pending: string[] = old.pending.slice(retry.length);
    let through = old.through;
    for (const item of documents) {
      const data = item.data()!;
      const sentAt: number = data.sentAt?.toMillis?.() || 0;
      through = Math.max(through, sentAt);
      if (data.kind !== "enc" || !data.ciphertext || "retractedAt" in data) continue;
      const result = await engine.decryptStatus(conversation, data.senderId, data.ciphertext);
      if (result.plaintext === null) {
        pending.push(item.id);
        continue;
      }
      const content = parseEnvelope(result.plaintext);
      if (content.t === "text" && content.b) rows.set(item.id, { id: item.id, sender: data.senderId, sentAt, text: content.b });
    }
    for (const id of gone) rows.delete(id);
    const next: State = {
      rows: [...rows.values()].sort((a, b) => a.sentAt - b.sentAt),
      pending: [...new Set(pending)].filter((id) => !gone.has(id)),
      through,
      checkedAt,
    };
    await save(uid, conversation, next);
    return next.rows;
  } catch {
    return old.rows;
  }
}
