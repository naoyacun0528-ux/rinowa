import { openDatabase, readRecord, databaseTransaction } from "./indexedDb";
import { assertActiveOwner } from "./accountStorage";

type SealedSecret = {
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  sealed: ArrayBuffer;
};

function database() {
  return openDatabase("rinowa-device-secrets", 1, ["secrets"]);
}

function rowKey(uid: string, device: string, curve: string) {
  return `${uid}:${device}:${curve}`;
}

function aadFor(uid: string, device: string, curve: string) {
  return new TextEncoder().encode(`rinowa-device-secret:${uid}:${device}:${curve}`);
}

/** サーバーが自動発行した端末固有の合言葉を、非抽出 WebCrypto 鍵で包んで IndexedDB へ保存する。 */
export async function saveDeviceSecret(
  uid: string,
  device: string,
  curve: string,
  secret: string,
): Promise<void> {
  if (!/^[0-9a-f]{64}$/.test(secret) || typeof indexedDB === "undefined") return;
  assertActiveOwner(uid);
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(secret);
  let sealed: ArrayBuffer;
  try {
    sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aadFor(uid, device, curve) },
      key,
      plain,
    );
  } finally {
    plain.fill(0);
  }
  const db = await database();
  try {
    assertActiveOwner(uid);
    const record: SealedSecret = { key, iv, sealed };
    await databaseTransaction(db, "secrets", "readwrite", (tx) => {
      tx.objectStore("secrets").put(record, rowKey(uid, device, curve));
    });
  } finally {
    db.close();
  }
}

export async function loadDeviceSecret(
  uid: string,
  device: string,
  curve: string,
): Promise<string> {
  if (typeof indexedDB === "undefined") return "";
  const db = await database();
  try {
    const record = await readRecord<SealedSecret>(db, "secrets", rowKey(uid, device, curve));
    if (!record) return "";
    const bytes = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: record.iv, additionalData: aadFor(uid, device, curve) },
        record.key,
        record.sealed,
      ),
    );
    try {
      const value = new TextDecoder().decode(bytes);
      return /^[0-9a-f]{64}$/.test(value) ? value : "";
    } finally {
      bytes.fill(0);
    }
  } catch {
    return "";
  } finally {
    db.close();
  }
}

export async function deleteDeviceSecret(
  uid: string,
  device: string,
  curve: string,
): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await database();
  try {
    await databaseTransaction(db, "secrets", "readwrite", (tx) => {
      tx.objectStore("secrets").delete(rowKey(uid, device, curve));
    });
  } finally {
    db.close();
  }
}
