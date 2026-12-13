import {
  openDatabase,
  readRecord,
  databaseTransaction,
  serialQueue,
} from "./indexedDb";
import { assertActiveOwner } from "./accountStorage";
export type ArchiveEntry = {
  c: string;
  m: string;
  s: string;
  t: number;
  e: string;
};
type SealedArchive = {
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  sealed: ArrayBuffer;
};
const serialize = serialQueue();
function store() {
  return openDatabase("rinowa-restored", 1, ["archives"]);
}
async function get(
  database: IDBDatabase,
  id: string,
): Promise<
  | { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; sealed: ArrayBuffer }
  | undefined
> {
  return readRecord<SealedArchive>(database, "archives", id);
}
export async function loadArchive(uid: string): Promise<ArchiveEntry[]> {
  const database = await store();
  try {
    const record = await get(database, uid);
    if (!record) return [];
    const entries: unknown = JSON.parse(
      new TextDecoder().decode(
        await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: record.iv,
            additionalData: new TextEncoder().encode(uid),
          },
          record.key,
          record.sealed,
        ),
      ),
    );
    validateEntries(entries);
    return entries;
  } finally {
    database.close();
  }
}
function validateEntries(entries: unknown): asserts entries is ArchiveEntry[] {
  if (
    !Array.isArray(entries) ||
    !entries.every(
      (entry) =>
        entry &&
        typeof entry.c === "string" &&
        typeof entry.m === "string" &&
        typeof entry.s === "string" &&
        typeof entry.e === "string" &&
        Number.isFinite(entry.t),
    )
  )
    throw new Error("バックアップの内容が壊れています");
}
export function saveArchive(uid: string, entries: ArchiveEntry[]) {
  validateEntries(entries);
  // 呼び出し後に配列を書き換えられても、検査済みの内容だけを保存する。
  const incoming = entries.map((entry) => ({ ...entry }));
  return serialize(`archive:${uid}`, async () => {
    assertActiveOwner(uid);
    const existing = await loadArchive(uid);
    const combined = new Map(
      [...existing, ...incoming].map((entry) => [
        JSON.stringify([entry.c, entry.m]),
        entry,
      ]),
    );
    const database = await store();
    try {
      const key =
        (await get(database, uid))?.key ||
        (await crypto.subtle.generateKey(
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"],
        ));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(uid) },
        key,
        new TextEncoder().encode(JSON.stringify([...combined.values()])),
      );
      await databaseTransaction(
        database,
        "archives",
        "readwrite",
        (transaction) => {
          assertActiveOwner(uid);
          transaction.objectStore("archives").put({ key, iv, sealed }, uid);
        },
      );
      window.dispatchEvent(new Event("rinowa-archive-restored"));
    } finally {
      database.close();
    }
  });
}
