// 退会後の遅れた書き込みは止める。途中の片付けは Firebase を始める前に再開する。
const retired = new Set<string>();
const pendingKey = "rinowa-erasure-pending";
const retiredKey = "rinowa-retired-owners";
const channel =
  typeof BroadcastChannel === "undefined"
    ? null
    : new BroadcastChannel("rinowa-account-storage");
const ownerTags = new Map<string, string>();
async function tag(uid: string) {
  if (!ownerTags.has(uid))
    ownerTags.set(
      uid,
      Array.from(
        new Uint8Array(
          await crypto.subtle.digest("SHA-256", new TextEncoder().encode(uid)),
        ),
        (n) => n.toString(16).padStart(2, "0"),
      ).join(""),
    );
  return ownerTags.get(uid)!;
}
function pending(): string[] {
  return typeof localStorage === "undefined"
    ? []
    : JSON.parse(localStorage.getItem(pendingKey) || "[]");
}
export function assertActiveOwner(uid: string) {
  if (retired.has(uid))
    throw new Error("削除されたアカウントには保存できません");
}
export async function checkErasureAvailable() {
  if (typeof indexedDB.databases !== "function")
    throw new Error("このブラウザを更新してから、アカウントを削除してください");
  await indexedDB.databases();
  const probe = "rinowa-erasure-storage-check";
  localStorage.setItem(probe, "1");
  localStorage.removeItem(probe);
}
export async function checkActiveOwner(uid: string) {
  const tags: string[] =
    typeof localStorage === "undefined"
      ? []
      : JSON.parse(localStorage.getItem(retiredKey) || "[]");
  if (tags.includes(await tag(uid)) || pending().includes(uid))
    retired.add(uid);
  assertActiveOwner(uid);
}
function notify(uid: string) {
  retired.add(uid);
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent("rinowa-account-retired", { detail: uid }),
    );
}
channel?.addEventListener("message", (event) => {
  if (event.data?.type === "retired" && typeof event.data.uid === "string")
    notify(event.data.uid);
});
export async function retireAccount(uid: string) {
  // 何かを消す前に、やり直しの情報を確定させる。保存先が使えないことを黙って無視しない。
  localStorage.setItem(
    pendingKey,
    JSON.stringify([...new Set([...pending(), uid])]),
  );
  localStorage.setItem(
    retiredKey,
    JSON.stringify([
      ...new Set([
        ...JSON.parse(localStorage.getItem(retiredKey) || "[]"),
        await tag(uid),
      ]),
    ]),
  );
  notify(uid);
  channel?.postMessage({ type: "retired", uid });
}
/** 認証アカウントを消す前に保存し、途中終了しても次回起動で端末を掃除する。 */
export function prepareAccountErasure(uid: string) {
  localStorage.setItem(
    pendingKey,
    JSON.stringify([...new Set([...pending(), uid])]),
  );
}
export function cancelAccountErasure(uid: string) {
  const owners = pending().filter((owner) => owner !== uid);
  if (owners.length) localStorage.setItem(pendingKey, JSON.stringify(owners));
  else localStorage.removeItem(pendingKey);
}
async function deleteRows(
  name: string,
  store: string,
  belongs: (key: IDBValidKey) => boolean,
) {
  const names =
    typeof indexedDB.databases === "function"
      ? await indexedDB.databases()
      : null;
  if (names && !names.some((db) => db.name === name)) return;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    if (!db.objectStoreNames.contains(store)) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, "readwrite"),
        request = tx.objectStore(store).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (belongs(cursor.key)) cursor.delete();
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () =>
        reject(tx.error || new Error("保存データを削除できません"));
    });
  } finally {
    db.close();
  }
}
function deleteDatabase(name: string) {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    let timer: ReturnType<typeof setTimeout> | undefined;
    request.onsuccess = () => {
      clearTimeout(timer);
      resolve();
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(request.error);
    };
    request.onblocked = () => {
      timer ||= setTimeout(
        () =>
          reject(
            new Error(
              "他のRinowaのタブを閉じてから開き直してください。端末のデータ削除を再開します。",
            ),
          ),
        10000,
      );
    };
  });
}
export async function eraseAccountStorage(uid: string) {
  retired.add(uid);
  localStorage.setItem(
    retiredKey,
    JSON.stringify([
      ...new Set([
        ...JSON.parse(localStorage.getItem(retiredKey) || "[]"),
        await tag(uid),
      ]),
    ]),
  );
  await Promise.all([
    ...[
      ["rinowa-restored", "archives"],
      ["rinowa-device-meta", "devices"],
      ["rinowa-crypto-protection", "settings"],
      ["rinowa-outbox", "messages"],
      ["rinowa-backup-settings", "settings"],
      ["rinowa-backup-snapshot", "snapshots"],
      ["rinowa-push-settings", "settings"],
    ].map(([db, store]) => deleteRows(db, store, (key) => key === uid)),
    deleteRows(
      "rinowa-device-secrets",
      "secrets",
      (key) => typeof key === "string" && key.startsWith(`${uid}:`),
    ),
    deleteRows("rinowa-threads", "threads", (key) => {
      try {
        return typeof key === "string" && JSON.parse(key)[0] === uid;
      } catch {
        return false;
      }
    }),
    deleteRows("rinowa-search", "rows", (key) => {
      try {
        return typeof key === "string" && JSON.parse(key)[0] === uid;
      } catch {
        return false;
      }
    }),
    deleteRows("rinowa-threads", "previews", (key) => {
      try {
        return typeof key === "string" && JSON.parse(key)[0] === uid;
      } catch {
        return false;
      }
    }),
    deleteRows("rinowa-threads", "receipts", (key) => {
      try {
        return typeof key === "string" && JSON.parse(key)[0] === uid;
      } catch {
        return false;
      }
    }),
    deleteRows("rinowa-media-cache", "files", (key) => {
      try {
        return typeof key === "string" && JSON.parse(key)[0] === uid;
      } catch {
        return false;
      }
    }),
    deleteRows("rinowa-media-cache", "metadata", (key) => {
      try {
        return typeof key === "string" && JSON.parse(key)[0] === uid;
      } catch {
        return false;
      }
    }),
  ]);
  // SDK は渡した保存名に接尾辞を付ける。SDK の下位データベースもすべて含める。
  const names = await indexedDB.databases();
  for (const { name } of names)
    if (
      name &&
      (name === `rinowa-web-crypto-${uid}` ||
        name.startsWith(`rinowa-web-crypto-${uid}::`) ||
        name.startsWith(`rinowa-web-crypto-${uid}-`))
    )
      await deleteDatabase(name);
  const device = localStorage.getItem(`rinowa-web-device:${uid}`);
  for (const storage of [localStorage, sessionStorage])
    for (const key of Object.keys(storage)) {
      const direct = [
        `rinowa-web-device:${uid}`,
        `rinowa-setup-step:${uid}`,
        `rinowa-history-approval:${uid}`,
        `rinowa-hide-unreadable:${uid}`,
      ].includes(key);
      const ledger =
        key.startsWith(`rinowa-web-mailbox:${uid}:`) ||
        key.startsWith(`rinowa-fallback:${uid}:`) ||
        key.startsWith(`rinowa-history-done:${uid}:`) ||
        key.startsWith(`rinowa-history-sent:${uid}:`) ||
        key.startsWith(`rinowa-device-trusted:${uid}:`);
      let viewed = false;
      try {
        viewed =
          key.startsWith("rinowa-viewed:") &&
          JSON.parse(key.slice("rinowa-viewed:".length))[0] === uid;
      } catch {
        /* この人の閲覧記録ではない。 */
      }
      if (
        direct ||
        ledger ||
        viewed ||
        (device && key.startsWith(`rinowa-known-devices:${device}:`))
      )
        storage.removeItem(key);
    }
  // Firestore のキャッシュはアカウント間で共有される。全タブが接続を閉じてから捨てる。
  for (const { name } of await indexedDB.databases())
    if (name?.startsWith("firestore/")) await deleteDatabase(name);
  localStorage.setItem(
    pendingKey,
    JSON.stringify(pending().filter((owner) => owner !== uid)),
  );
  if (!pending().length) localStorage.removeItem(pendingKey);
}
export async function resumeAccountErasure() {
  for (const uid of pending()) await eraseAccountStorage(uid);
}
