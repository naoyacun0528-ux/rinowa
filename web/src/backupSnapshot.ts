import { openDatabase, readRecord, databaseTransaction } from "./indexedDb";
import { assertActiveOwner } from "./accountStorage";
// バックアップ全体の暗号文。画面用の上限つきキャッシュとは別。
async function database() {
  return openDatabase("rinowa-backup-snapshot", 1, ["snapshots"]);
}
export async function readBackupSnapshot(
  uid: string,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const db = await database();
  try {
    return (
      (await readRecord<Uint8Array<ArrayBuffer>>(db, "snapshots", uid)) || null
    );
  } finally {
    db.close();
  }
}
export async function saveBackupSnapshot(
  uid: string,
  bytes: Uint8Array<ArrayBuffer>,
) {
  const db = await database();
  try {
    await databaseTransaction(db, "snapshots", "readwrite", (tx) => {
      assertActiveOwner(uid);
      tx.objectStore("snapshots").put(bytes, uid);
    });
  } finally {
    db.close();
  }
}
