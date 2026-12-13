import { openDatabase, readRecord, databaseTransaction } from "./indexedDb";
import { assertActiveOwner } from "./accountStorage";
type PushSettings = {
  enabled: boolean;
  showBody: boolean;
  revision?: number;
  key?: CryptoKey;
  iv?: Uint8Array<ArrayBuffer>;
  sealed?: ArrayBuffer;
};
function database() {
  return openDatabase("rinowa-push-settings", 1, ["settings"]);
}
export async function pushSettings(uid: string): Promise<PushSettings | null> {
  const db = await database();
  try {
    return (await readRecord<PushSettings>(db, "settings", uid)) || null;
  } finally {
    db.close();
  }
}
async function update(
  uid: string,
  change: (value: PushSettings | null) => PushSettings | null,
) {
  const db = await database();
  try {
    await databaseTransaction(db, "settings", "readwrite", (tx) => {
      assertActiveOwner(uid);
      const store = tx.objectStore("settings");
      const request = store.get(uid);
      request.onsuccess = () => {
        const value = change(request.result || null);
        if (value) store.put(value, uid);
      };
    });
  } finally {
    db.close();
  }
}
export async function setPushPreferences(
  uid: string,
  enabled: boolean,
  showBody: boolean,
) {
  await update(uid, (existing) => ({
    ...(enabled && showBody ? existing : {}),
    enabled,
    showBody,
    revision: (existing?.revision || 0) + 1,
  }));
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event("rinowa-push-settings"));
}
export async function savePushKeys(uid: string, roomKeys: string) {
  const settings = await pushSettings(uid);
  if (!settings?.enabled || !settings.showBody) return;
  const key =
    settings.key ||
    (await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(uid) },
    key,
    new TextEncoder().encode(roomKeys),
  );
  // SDK の鍵を書き出し・保護している間に、通知が切られたかもしれない。
  await update(uid, (latest) =>
    latest?.enabled && latest.showBody && latest.revision === settings.revision
      ? { ...latest, key, iv, sealed }
      : null,
  );
}
export async function openPushKeys(uid: string) {
  const value = await pushSettings(uid);
  if (
    !value?.enabled ||
    !value.showBody ||
    !value.key ||
    !value.iv ||
    !value.sealed
  )
    return null;
  return new TextDecoder().decode(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: value.iv,
        additionalData: new TextEncoder().encode(uid),
      },
      value.key,
      value.sealed,
    ),
  );
}
