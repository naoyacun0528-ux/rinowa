import { openDatabase, databaseTransaction } from "./indexedDb";
import { assertActiveOwner } from "./accountStorage";

/** 端末IDを暗号ストアと同じIndexedDBにも控え、localStorageだけの消去に備える。 */
export async function durableCryptoDevice(uid: string) {
  const database = await openDatabase("rinowa-device-meta", 1, ["devices"]);
  try {
    const key = `rinowa-web-device:${uid}`;
    assertActiveOwner(uid);
    const device = await databaseTransaction<string>(
      database,
      "devices",
      "readwrite",
      (tx, result) => {
        const store = tx.objectStore("devices");
        const request = store.get(uid);
        let value = "";
        request.onsuccess = () => {
          try {
            value =
              request.result ||
              localStorage.getItem(key) ||
              Array.from(crypto.getRandomValues(new Uint8Array(10)), (n) =>
                n.toString(16).padStart(2, "0"),
              )
                .join("")
                .toUpperCase();
            assertActiveOwner(uid);
            store.put(value, uid);
            result(value);
          } catch (error) {
            tx.abort();
            // abortは共通処理から呼び出し元へ失敗を返す。
          }
        };
      },
    );
    assertActiveOwner(uid);
    localStorage.setItem(key, device);
    return device;
  } finally {
    database.close();
  }
}

/**
 * 同じ暗号ストアを複数のタブで同時に開かない。閉じるかタブ終了まで保持する。
 *
 * 使用中なら空くのを待つ。すぐに断ると、再読み込みで前の画面がまだ片付いていないだけのときや、
 * 別のタブを閉じたあとも、開き直すまで進めなかった。待ちが3秒を超えたら [onBusy] で知らせる。
 */
export async function acquireCryptoStore(uid: string, onBusy: () => void = () => {}): Promise<() => void> {
  if (!navigator.locks)
    throw new Error(
      "安全に暗号鍵を開くため、このブラウザを最新版に更新してください",
    );
  return new Promise((resolve, reject) => {
    let release: () => void;
    const finished = new Promise<void>((done) => {
      release = done;
    });
    const busy = setTimeout(onBusy, 3000);
    void navigator.locks
      .request(`rinowa-crypto:${uid}`, async () => {
        clearTimeout(busy);
        resolve(release!);
        await finished;
      })
      .catch((error) => {
        clearTimeout(busy);
        reject(error);
      });
  });
}
