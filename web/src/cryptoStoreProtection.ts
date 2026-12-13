import { openDatabase, readRecord, databaseTransaction } from "./indexedDb";
import { assertActiveOwner } from "./accountStorage";

type Protection =
  | { mode: "legacy" }
  | {
      mode: "encrypted";
      key: CryptoKey;
      iv: Uint8Array<ArrayBuffer>;
      sealed: ArrayBuffer;
    };

function database() {
  return openDatabase("rinowa-crypto-protection", 1, ["settings"]);
}

/** SDK用のランダム鍵を非抽出WebCrypto鍵で包む。失敗時に鍵や端末を作り直さない。 */
export async function cryptoStoreKey(
  uid: string,
  storeName: string,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const db = await database();
  try {
    let record = await readRecord<Protection>(db, "settings", uid);
    const aad = new TextEncoder().encode(
      `rinowa-crypto-store:${uid}:${storeName}`,
    );
    if (!record) {
      // 列挙できないブラウザでは、既存保存庫を暗号化指定で壊さない側を選ぶ。
      const existing =
        typeof indexedDB.databases !== "function" ||
        (await indexedDB.databases()).some((db) =>
          db.name?.startsWith(storeName),
        );
      if (existing) record = { mode: "legacy" };
      else {
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        try {
          const key = await crypto.subtle.generateKey(
            { name: "AES-GCM", length: 256 },
            false,
            ["encrypt", "decrypt"],
          );
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const sealed = await crypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData: aad },
            key,
            bytes,
          );
          record = { mode: "encrypted", key, iv, sealed };
        } finally {
          bytes.fill(0);
        }
      }
      assertActiveOwner(uid);
      await databaseTransaction(db, "settings", "readwrite", (tx) => {
        tx.objectStore("settings").add(record!, uid);
      });
    }
    assertActiveOwner(uid);
    if (record.mode === "legacy") return undefined;
    if (record.mode !== "encrypted")
      throw new Error("暗号鍵の保存形式を確認できません");
    const bytes = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: record.iv, additionalData: aad },
        record.key,
        record.sealed,
      ),
    );
    if (bytes.length !== 32) {
      bytes.fill(0);
      throw new Error("暗号鍵を開けません");
    }
    return bytes;
  } finally {
    db.close();
  }
}
