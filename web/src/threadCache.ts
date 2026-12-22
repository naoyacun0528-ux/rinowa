import {
  openDatabase,
  readRecord,
  databaseTransaction,
  serialQueue,
} from "./indexedDb";
import { assertActiveOwner } from "./accountStorage";
import { cleanEnvelope, type Envelope } from "./envelope";
import {
  recentThreadRows,
  THREAD_BYTE_LIMIT,
  THREAD_COUNT_LIMIT,
  THREAD_TOTAL_BYTES,
} from "./cachePolicy";
import { mergeReadPositions } from "./readReceipt";

export type CachedMessage = {
  id: string;
  senderId: string;
  kind: string;
  ciphertext?: string;
  text?: string;
  sentAt: number;
  content?: Envelope;
  retracted?: boolean;
  retractedSeenBy?: string[];
  replyToId?: string;
  replyToName?: string;
};
type SealedRecord = {
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  sealed: ArrayBuffer;
  touched?: number;
};
const serialWrite = serialQueue();
function database() {
  return openDatabase("rinowa-threads", 3, ["threads", "previews", "receipts"]);
}
async function record(
  db: IDBDatabase,
  id: string,
  store = "threads",
): Promise<SealedRecord | undefined> {
  return readRecord<SealedRecord>(db, store, id);
}

export async function loadReadPositions(
  uid: string,
  conversation: string,
): Promise<Record<string, number>> {
  assertActiveOwner(uid);
  const db = await database(),
    id = JSON.stringify([uid, conversation]);
  try {
    const value = await record(db, id, "receipts");
    if (!value) return {};
    const bytes = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: value.iv,
        additionalData: new TextEncoder().encode(id),
      },
      value.key,
      value.sealed,
    );
    assertActiveOwner(uid);
    return mergeReadPositions({}, JSON.parse(new TextDecoder().decode(bytes)));
  } finally {
    db.close();
  }
}
export function saveReadPositions(
  uid: string,
  conversation: string,
  incoming: Record<string, number>,
) {
  const id = JSON.stringify([uid, conversation]);
  return serialWrite(`receipts:${id}`, async () => {
    const db = await database();
    try {
      const existing = await record(db, id, "receipts");
      let known = {};
      if (existing)
        known = JSON.parse(
          new TextDecoder().decode(
            await crypto.subtle.decrypt(
              {
                name: "AES-GCM",
                iv: existing.iv,
                additionalData: new TextEncoder().encode(id),
              },
              existing.key,
              existing.sealed,
            ),
          ),
        );
      const key =
        existing?.key ||
        (await crypto.subtle.generateKey(
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"],
        ));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(id) },
        key,
        new TextEncoder().encode(
          JSON.stringify(mergeReadPositions(known, incoming)),
        ),
      );
      assertActiveOwner(uid);
      await databaseTransaction(db, "receipts", "readwrite", (tx) => {
        const store = tx.objectStore("receipts");
        store.put({ key, iv, sealed, touched: Date.now() }, id);
        const entries: { id: IDBValidKey; touched: number }[] = [],
          request = store.openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (cursor) {
            entries.push({
              id: cursor.key,
              touched: cursor.value.touched || 0,
            });
            cursor.continue();
            return;
          }
          for (const entry of entries
            .sort((a, b) => a.touched - b.touched)
            .slice(0, Math.max(0, entries.length - 200)))
            store.delete(entry.id);
        };
      });
    } finally {
      db.close();
    }
  });
}

export type CachedPreview = { at: number; text: string; senderId: string };
export async function loadPreviews(
  uid: string,
): Promise<Record<string, CachedPreview>> {
  assertActiveOwner(uid);
  const db = await database();
  try {
    const records = await databaseTransaction<
      { id: string; value: SealedRecord }[]
    >(db, "previews", "readonly", (tx, done) => {
      const result: { id: string; value: SealedRecord }[] = [];
      const request = tx.objectStore("previews").openCursor();
      request.onsuccess = () => {
        const row = request.result;
        if (!row) return;
        if (typeof row.key === "string" && JSON.parse(row.key)[0] === uid)
          result.push({ id: row.key, value: row.value });
        row.continue();
      };
      done(result);
    });
    const rows = await Promise.all(
      records.map(async ({ id, value }) => {
        try {
          const bytes = await crypto.subtle.decrypt(
            {
              name: "AES-GCM",
              iv: value.iv,
              additionalData: new TextEncoder().encode(id),
            },
            value.key,
            value.sealed,
          );
          return [
            JSON.parse(id)[1],
            JSON.parse(new TextDecoder().decode(bytes)) as CachedPreview,
          ] as const;
        } catch {
          return null;
        } // 壊れた使い捨ての表示用データは取り直す。
      }),
    );
    assertActiveOwner(uid);
    return Object.fromEntries(rows.filter((row) => row !== null));
  } finally {
    db.close();
  }
}
export function savePreview(
  uid: string,
  conversation: string,
  preview: CachedPreview,
) {
  const id = JSON.stringify([uid, conversation]);
  return serialWrite(`preview:${id}`, async () => {
    const db = await database();
    try {
      const key =
        (await record(db, id, "previews"))?.key ||
        (await crypto.subtle.generateKey(
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"],
        ));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(id) },
        key,
        new TextEncoder().encode(JSON.stringify(preview)),
      );
      assertActiveOwner(uid);
      await databaseTransaction(db, "previews", "readwrite", (tx) => {
        const store = tx.objectStore("previews");
        store.put({ key, iv, sealed, touched: Date.now() }, id);
        const entries: { id: IDBValidKey; size: number; touched: number }[] =
          [];
        const request = store.openCursor();
        request.onsuccess = () => {
          const row = request.result;
          if (row) {
            const value = row.value as SealedRecord;
            entries.push({
              id: row.key,
              size: value.sealed.byteLength,
              touched: value.touched || 0,
            });
            row.continue();
            return;
          }
          let total = entries.reduce((sum, entry) => sum + entry.size, 0),
            count = entries.length;
          for (const entry of entries.sort((a, b) => a.touched - b.touched)) {
            if (count <= 200 && total <= 4 * 1024 * 1024) break;
            store.delete(entry.id);
            count--;
            total -= entry.size;
          }
        };
      });
    } finally {
      db.close();
    }
  });
}
export async function loadThread(
  uid: string,
  conversation: string,
): Promise<CachedMessage[]> {
  assertActiveOwner(uid);
  const db = await database(),
    id = JSON.stringify([uid, conversation]);
  try {
    const value = await record(db, id);
    if (!value) return [];
    const rows: CachedMessage[] = JSON.parse(
      new TextDecoder().decode(
        await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: value.iv,
            additionalData: new TextEncoder().encode(id),
          },
          value.key,
          value.sealed,
        ),
      ),
    );
    assertActiveOwner(uid);
    // 前の版が残した控えにも、形の合わない本文が混ざっていることがある。
    for (const row of rows) if (row.content) row.content = cleanEnvelope(row.content);
    const recent = recentThreadRows(rows);
    if (rows.length !== recent.length)
      void saveThread(uid, conversation, recent).catch(() => {});
    return recent;
  } finally {
    db.close();
  }
}
export function saveThread(
  uid: string,
  conversation: string,
  rows: CachedMessage[],
) {
  const id = JSON.stringify([uid, conversation]);
  return serialWrite(`thread:${id}`, async () => {
    const db = await database();
    try {
      const key =
        (await record(db, id))?.key ||
        (await crypto.subtle.generateKey(
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"],
        ));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      // 保存するのは、この端末で開けたメッセージだけ。送信待ちや開けていない行は保存しない。
      const readable = recentThreadRows(rows);
      let body = new TextEncoder().encode(JSON.stringify(readable));
      while (body.byteLength > THREAD_BYTE_LIMIT && readable.length) {
        readable.shift();
        body = new TextEncoder().encode(JSON.stringify(readable));
      }
      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(id) },
        key,
        body,
      );
      assertActiveOwner(uid);
      await databaseTransaction(db, "threads", "readwrite", (tx) => {
        const store = tx.objectStore("threads");
        store.put({ key, iv, sealed, touched: Date.now() }, id);
        const entries: { key: IDBValidKey; size: number; touched: number }[] =
          [];
        const request = store.openCursor();
        request.onsuccess = () => {
          const row = request.result;
          if (row) {
            const entry = row.value as SealedRecord;
            entries.push({
              key: row.key,
              size: entry.sealed.byteLength,
              touched: entry.touched || 0,
            });
            row.continue();
            return;
          }
          let total = entries.reduce((sum, entry) => sum + entry.size, 0),
            count = entries.length;
          for (const entry of entries.sort((a, b) => a.touched - b.touched)) {
            if (count <= THREAD_COUNT_LIMIT && total <= THREAD_TOTAL_BYTES)
              break;
            store.delete(entry.key);
            total -= entry.size;
            count--;
          }
        };
      });
      window.dispatchEvent(
        new CustomEvent("rinowa-thread-saved", {
          detail: { uid, conversation },
        }),
      );
    } finally {
      db.close();
    }
  });
}

export function messagePreview(
  row: Pick<CachedMessage, "content" | "text" | "retracted">,
) {
  if (row.retracted) return "メッセージの送信を取り消しました";
  if (row.content?.t === "text") return row.content.b || "";
  return (
    (
      {
        image: "写真",
        video: "動画",
        sticker: "スタンプ",
        call: "通話",
      } as Record<string, string>
    )[row.content?.t || ""] ||
    row.text ||
    ""
  );
}
