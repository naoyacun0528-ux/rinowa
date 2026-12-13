import { openDatabase, databaseTransaction } from "./indexedDb";
import { assertActiveOwner } from "./accountStorage";
import { MEDIA_ENTRY_BYTES, mediaCacheBudget } from "./cachePolicy";

type Entry = { bytes: ArrayBuffer; touched: number };
type Metadata = { size: number; touched: number };
function database() {
  return openDatabase(
    "rinowa-media-cache",
    2,
    ["files", "metadata"],
    (_db, transaction, oldVersion) => {
      if (oldVersion !== 1) return;
      const metadata = transaction.objectStore("metadata");
      const cursor = transaction.objectStore("files").openCursor();
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (row) {
          const entry = row.value as Entry;
          metadata.put(
            { size: entry.bytes.byteLength, touched: entry.touched },
            row.key,
          );
          row.continue();
        }
      };
    },
  );
}
const recordKey = (uid: string, id: string, storage: string) =>
  JSON.stringify([uid, storage, id]);
async function budget() {
  try {
    const estimate = await navigator.storage?.estimate();
    return mediaCacheBudget(estimate?.quota, estimate?.usage);
  } catch {
    return mediaCacheBudget();
  }
}
// 大きさは小さな付帯情報で数える。動画を丸ごと複製して測らない。
function prune(tx: IDBTransaction, maximum: number, keep?: string) {
  const files = tx.objectStore("files"),
    metadata = tx.objectStore("metadata");
  const entries: { key: IDBValidKey; size: number; touched: number }[] = [];
  const request = metadata.openCursor();
  request.onsuccess = () => {
    const row = request.result;
    if (row) {
      entries.push({ key: row.key, ...(row.value as Metadata) });
      row.continue();
      return;
    }
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    entries.sort((a, b) =>
      a.key === keep ? 1 : b.key === keep ? -1 : a.touched - b.touched,
    );
    for (const entry of entries) {
      if (total <= maximum) break;
      files.delete(entry.key);
      metadata.delete(entry.key);
      total -= entry.size;
    }
  };
}
// 保存するのは暗号化したファイルだけ（中身から名前を決める）。平文や鍵は保存しない。
export async function readMediaCache(
  uid: string,
  id: string,
  storage: string,
): Promise<Uint8Array<ArrayBuffer> | null> {
  assertActiveOwner(uid);
  const maximum = await budget(),
    db = await database(),
    key = recordKey(uid, id, storage);
  try {
    return await databaseTransaction<Uint8Array<ArrayBuffer> | null>(
      db,
      ["files", "metadata"],
      "readwrite",
      (tx, result) => {
        const store = tx.objectStore("files");
        const request = store.get(key);
        let bytes: Uint8Array<ArrayBuffer> | null = null;
        request.onsuccess = () => {
          try {
            assertActiveOwner(uid);
          } catch {
            tx.abort();
            return;
          }
          const entry = request.result as Entry | undefined;
          if (entry) {
            bytes = new Uint8Array(entry.bytes);
            tx.objectStore("metadata").put(
              {
                size: entry.bytes.byteLength,
                touched: Date.now(),
              } satisfies Metadata,
              key,
            );
          }
          result(bytes);
          prune(tx, maximum, key);
        };
      },
    );
  } finally {
    db.close();
  }
}
export async function saveMediaCache(
  uid: string,
  id: string,
  storage: string,
  bytes: Uint8Array<ArrayBuffer>,
) {
  const maximum = await budget(),
    db = await database(),
    key = recordKey(uid, id, storage);
  try {
    assertActiveOwner(uid);
    await databaseTransaction(db, ["files", "metadata"], "readwrite", (tx) => {
      if (bytes.byteLength <= Math.min(MEDIA_ENTRY_BYTES, maximum / 2)) {
        tx.objectStore("files").put(
          {
            bytes:
              bytes.buffer.byteLength === bytes.byteLength
                ? bytes.buffer
                : bytes.slice().buffer,
            touched: Date.now(),
          } satisfies Entry,
          key,
        );
        tx.objectStore("metadata").put(
          { size: bytes.byteLength, touched: Date.now() } satisfies Metadata,
          key,
        );
      }
      prune(tx, maximum, key);
    });
  } finally {
    db.close();
  }
}
